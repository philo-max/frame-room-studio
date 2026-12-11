const fs = require('node:fs');
const netMod = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, ipcMain, Menu, net, protocol, session, shell } = require('electron');

const APP_SCHEME = 'app';
const APP_HOST = 'frame-room';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const ICON_PATH = path.join(__dirname, 'icon.png');
const PRELOAD_PATH = path.join(__dirname, 'preload.cjs');
const DEV_URL = process.env.ELECTRON_RENDERER_URL;

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow = null;
let activeChild = null;
let cancelRequested = false;

function getPipelineRoot() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'pipeline');
  }
  return path.resolve(__dirname, '..');
}

function getRunsRoot() {
  return path.join(app.getPath('userData'), 'runs');
}

function isInsideRunsRoot(targetPath) {
  if (typeof targetPath !== 'string' || !targetPath) return false;
  const root = path.resolve(getRunsRoot());
  const resolved = path.resolve(targetPath);
  return resolved === root || resolved.startsWith(`${root}${path.sep}`);
}

function loadLocalEnvVars() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.PYTHONIOENCODING = 'utf-8';
  env.PYTHONUTF8 = '1';

  const candidates = [
    path.join(app.getPath('userData'), '.env'),
    path.join(process.cwd(), '.env'),
    path.resolve(__dirname, '..', '.env'),
  ];
  for (const filePath of candidates) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const lines = fs.readFileSync(filePath, 'utf-8').split(/\r?\n/);
      for (const raw of lines) {
        const line = raw.trim();
        if (!line || line.startsWith('#')) continue;
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        const key = line.slice(0, eq).trim();
        const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
        if (key && !(key in env && env[key])) {
          env[key] = val;
        }
      }
    } catch {
      // Ignore unreadable optional .env files.
    }
  }
  return env;
}

function checkCommandAvailable(cmd, args = ['--version']) {
  const res = spawnSync(cmd, args, { encoding: 'utf-8', timeout: 4000, windowsHide: true });
  if (res.error || res.status !== 0) return { ok: false, version: '' };
  const firstLine = `${res.stdout || res.stderr || ''}`.split(/\r?\n/)[0]?.trim() || '';
  return { ok: true, version: firstLine };
}

function checkTcpPort(host, port) {
  return new Promise((resolve) => {
    const sock = new netMod.Socket();
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(500);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, host);
  });
}

function resolveDistFile(pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname || '/');
  } catch {
    return null;
  }

  const relative = decoded.replace(/^\/+/, '') || 'index.html';
  const candidate = path.resolve(DIST_DIR, relative);
  if (candidate !== DIST_DIR && !candidate.startsWith(`${DIST_DIR}${path.sep}`)) {
    return null;
  }

  try {
    if (fs.statSync(candidate).isFile()) {
      return candidate;
    }
  } catch {
    // Fall through to SPA fallback check below.
  }

  if (path.extname(relative)) {
    return null;
  }

  const fallback = path.join(DIST_DIR, 'index.html');
  return fs.existsSync(fallback) ? fallback : null;
}

function registerAppProtocol() {
  protocol.handle(APP_SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.host !== APP_HOST) {
      return new Response('Not Found', { status: 404 });
    }

    const filePath = resolveDistFile(url.pathname);
    if (!filePath) {
      return new Response('Not Found', { status: 404 });
    }

    return net.fetch(pathToFileURL(filePath).toString());
  });
}

function isAllowedNavigation(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    if (DEV_URL) {
      return parsed.origin === new URL(DEV_URL).origin;
    }
    return parsed.origin === APP_ORIGIN;
  } catch {
    return false;
  }
}

function sendLog(sender, stream, text) {
  if (!sender.isDestroyed()) {
    sender.send('pipeline:log', { stream, text, timestamp: Date.now() });
  }
}

function killActiveChild() {
  if (!activeChild || activeChild.killed) return false;
  const pid = activeChild.pid;
  cancelRequested = true;
  if (process.platform === 'win32' && pid) {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  } else {
    activeChild.kill('SIGTERM');
  }
  activeChild = null;
  return true;
}

function spawnPythonStep(scriptPath, args, cwd, env, sender) {
  return new Promise((resolve) => {
    const child = spawn('python', ['-u', scriptPath, ...args], {
      cwd,
      env,
      windowsHide: true,
    });
    activeChild = child;

    const handleChunk = (stream) => (buf) => {
      const text = buf.toString('utf-8');
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) sendLog(sender, stream, line);
      }
    };

    child.stdout.on('data', handleChunk('stdout'));
    child.stderr.on('data', handleChunk('stderr'));

    child.on('error', (err) => {
      activeChild = null;
      sendLog(sender, 'stderr', `启动 Python 失败：${err.message}`);
      resolve(1);
    });

    child.on('close', (code) => {
      if (activeChild === child) activeChild = null;
      resolve(typeof code === 'number' ? code : 1);
    });
  });
}

function sanitizeSlug(raw) {
  const cleaned = String(raw || 'episode').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  return (cleaned || 'episode').slice(0, 48);
}

function registerPipelineIpc() {
  ipcMain.handle('pipeline:check-services', async () => {
    const env = loadLocalEnvVars();
    const python = checkCommandAvailable('python', ['--version']);
    const ffmpeg = checkCommandAvailable('ffmpeg', ['-version']);
    const [comfyui, indextts, cosyvoice] = await Promise.all([
      checkTcpPort('127.0.0.1', 8188),
      checkTcpPort('127.0.0.1', 9880),
      checkTcpPort('127.0.0.1', 50000),
    ]);
    return {
      python,
      ffmpeg,
      comfyui,
      indextts,
      cosyvoice,
      hasGeminiKey: Boolean(env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim()),
      hasMinimaxKey: Boolean(env.MINIMAX_API_KEY && env.MINIMAX_API_KEY.trim()),
      pipelineRoot: getPipelineRoot(),
      runsRoot: getRunsRoot(),
    };
  });

  ipcMain.handle('pipeline:cancel', () => ({ cancelled: killActiveChild() }));

  ipcMain.handle('pipeline:open-path', async (_event, targetPath) => {
    if (!isInsideRunsRoot(targetPath) || !fs.existsSync(targetPath)) {
      return { ok: false, error: '目标文件不存在或不在工作区输出目录内。' };
    }
    const err = await shell.openPath(targetPath);
    return err ? { ok: false, error: err } : { ok: true };
  });

  ipcMain.handle('pipeline:reveal-path', (_event, targetPath) => {
    if (!isInsideRunsRoot(targetPath) || !fs.existsSync(targetPath)) {
      return { ok: false, error: '目标路径不存在或不在工作区输出目录内。' };
    }
    shell.showItemInFolder(targetPath);
    return { ok: true };
  });

  ipcMain.handle('pipeline:run', async (event, payload) => {
    if (activeChild) {
      return { ok: false, error: '已有制片任务正在运行，请等待完成或先点击停止。' };
    }

    const sender = event.sender;
    cancelRequested = false;

    const {
      action = 'full',
      backend = 'edge',
      dryRun = false,
      episodeTitle = 'episode',
      episodeKey = 'default',
      shots = [],
    } = payload || {};

    if (!Array.isArray(shots) || shots.length === 0) {
      return { ok: false, error: '当前剧集还没有镜头，请先添加镜头。' };
    }

    const pipelineRoot = getPipelineRoot();
    const scriptsDir = path.join(pipelineRoot, 'scripts');
    const workflowsDir = path.join(pipelineRoot, 'workflows');
    if (!fs.existsSync(path.join(scriptsDir, 'tts_runner.py'))) {
      return { ok: false, error: `未找到制片脚本目录：${scriptsDir}` };
    }

    const runDir = path.join(getRunsRoot(), sanitizeSlug(episodeKey));
    const imagesDir = path.join(runDir, 'images');
    const audioDir = path.join(runDir, 'audio');
    const outputDir = path.join(runDir, 'output');
    fs.mkdirSync(imagesDir, { recursive: true });
    fs.mkdirSync(audioDir, { recursive: true });
    fs.mkdirSync(outputDir, { recursive: true });

    const cameras = ['zoom_in', 'pan_right', 'zoom_out', 'pan_left'];
    const storyboardShots = [];
    const shotIdByKey = new Map();

    for (let i = 0; i < shots.length; i += 1) {
      const s = shots[i];
      const key = `shot_${String(s.number || i + 1).padStart(2, '0')}`;
      shotIdByKey.set(key, s.id);

      let imageRel = '';
      if (s.imageBytes && s.imageBytes.byteLength > 0) {
        const ext = s.imageMime === 'image/png' ? '.png' : '.jpg';
        const imgPath = path.join(imagesDir, `${key}${ext}`);
        fs.writeFileSync(imgPath, Buffer.from(s.imageBytes));
        imageRel = `images/${key}${ext}`;
      }

      let audioRel = '';
      if (s.audioBytes && s.audioBytes.byteLength > 0) {
        const ext = /\.mp3$/i.test(s.audioName || '') ? '.mp3' : '.wav';
        const audPath = path.join(audioDir, `${key}_existing${ext}`);
        fs.writeFileSync(audPath, Buffer.from(s.audioBytes));
        audioRel = `audio/${key}_existing${ext}`;
      }

      storyboardShots.push({
        id: key,
        source_shot_id: s.id,
        speaker: 'narrator',
        dialogue: String(s.dialogue || '').trim(),
        camera: cameras[i % cameras.length],
        motion_backend: action === 'veo' ? 'veo' : action === 'comfy_i2v' ? 'comfyui' : 'kenburns',
        seed: 202600 + i + 1,
        image_prompt: String(s.prompt || s.action || s.dialogue || '').trim(),
        video_prompt: String(s.prompt || s.action || s.dialogue || '').trim(),
        image_path: imageRel,
        video_path: '',
        audio_path: audioRel,
        duration: 4.0,
      });
    }

    const storyboardPath = path.join(runDir, 'storyboard.json');
    fs.writeFileSync(
      storyboardPath,
      JSON.stringify(
        {
          episode_id: sanitizeSlug(episodeKey),
          title: episodeTitle,
          aspect_ratio: '16:9',
          bgm_path: '',
          shots: storyboardShots,
        },
        null,
        2,
      ) + '\n',
      'utf-8',
    );

    const env = loadLocalEnvVars();
    sendLog(sender, 'info', `工作目录：${runDir}`);

    const steps = [];
    if (action === 'tts') {
      steps.push({
        label: '批量配音与时长回写',
        script: path.join(scriptsDir, 'tts_runner.py'),
        args: [storyboardPath, '--backend', String(backend), '--force'],
      });
    } else if (action === 'full') {
      steps.push({
        label: '步骤 1/2：批量配音与时长回写',
        script: path.join(scriptsDir, 'tts_runner.py'),
        args: [storyboardPath, '--backend', String(backend), '--force'],
      });
      steps.push({
        label: '步骤 2/2：FFmpeg 自动运镜与字幕成片',
        script: path.join(scriptsDir, 'assemble.py'),
        args: [storyboardPath],
      });
    } else if (action === 'assemble') {
      steps.push({
        label: 'FFmpeg 自动运镜与字幕成片',
        script: path.join(scriptsDir, 'assemble.py'),
        args: [storyboardPath],
      });
    } else if (action === 'comfy_image' || action === 'comfy_i2v') {
      const mode = action === 'comfy_i2v' ? 'i2v' : 'image';
      const wf = path.join(
        workflowsDir,
        mode === 'i2v' ? 'i2v_wan22_5060_8gb.api.json' : 't2i_keyframe_lowvram.api.json',
      );
      const stepArgs = [storyboardPath, '--mode', mode, '--workflow', wf];
      if (dryRun) stepArgs.push('--dry-run');
      steps.push({
        label: mode === 'i2v' ? 'ComfyUI Wan 2.2 图生视频' : 'ComfyUI 批量生成底图',
        script: path.join(scriptsDir, 'comfy_runner.py'),
        args: stepArgs,
      });
    } else if (action === 'veo') {
      const stepArgs = [storyboardPath];
      if (dryRun) stepArgs.push('--dry-run');
      steps.push({
        label: 'Google Veo 3.1 高光视频',
        script: path.join(scriptsDir, 'veo_runner.py'),
        args: stepArgs,
      });
    } else {
      return { ok: false, error: `未知的制片动作：${action}` };
    }

    for (const step of steps) {
      if (cancelRequested) {
        sendLog(sender, 'info', '任务已被手动停止。');
        return { ok: false, cancelled: true, error: '任务已取消。', workDir: runDir };
      }
      sendLog(sender, 'info', `▶ ${step.label}`);
      const code = await spawnPythonStep(step.script, step.args, pipelineRoot, env, sender);
      if (cancelRequested) {
        sendLog(sender, 'info', '任务已被手动停止。');
        return { ok: false, cancelled: true, error: '任务已取消。', workDir: runDir };
      }
      if (code !== 0) {
        return { ok: false, exitCode: code, error: `${step.label} 执行失败（退出码 ${code}），请查看上方日志。`, workDir: runDir };
      }
    }

    // Read updated storyboard + generated audio back for UI sync
    const updated = JSON.parse(fs.readFileSync(storyboardPath, 'utf-8'));
    const generatedAudio = [];
    if (action === 'tts' || action === 'full') {
      for (const s of updated.shots || []) {
        const sourceId = shotIdByKey.get(s.id);
        if (!sourceId || !s.audio_path) continue;
        const absAudio = path.join(runDir, s.audio_path);
        if (fs.existsSync(absAudio)) {
          const buf = fs.readFileSync(absAudio);
          generatedAudio.push({
            shotId: sourceId,
            name: path.basename(absAudio),
            bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
            duration: s.audio_duration || s.duration || 0,
          });
        }
      }
    }

    const previewPath = path.join(outputDir, 'preview.mp4');
    const outputVideoPath =
      (action === 'full' || action === 'assemble') && fs.existsSync(previewPath) ? previewPath : '';

    sendLog(sender, 'info', outputVideoPath ? `✅ 成片已导出：${outputVideoPath}` : '✅ 制片步骤已完成。');

    return {
      ok: true,
      exitCode: 0,
      workDir: runDir,
      outputVideoPath,
      generatedAudio,
    };
  });
}

function createWindow() {
  const win = new BrowserWindow({
    title: '格间 · 漫剧制作台',
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#151513',
    show: false,
    autoHideMenuBar: true,
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) {
      event.preventDefault();
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  if (DEV_URL) {
    void win.loadURL(DEV_URL);
  } else {
    void win.loadURL(`${APP_ORIGIN}/`);
  }

  mainWindow = win;
  return win;
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);

  if (!DEV_URL) {
    registerAppProtocol();
  }

  registerPipelineIpc();

  session.defaultSession.on('will-download', (_event, item) => {
    if (item.getFilename().toLowerCase().endsWith('.zip')) {
      item.setSaveDialogOptions({
        title: '导出分镜包',
        buttonLabel: '保存',
      });
    }
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('before-quit', () => {
  killActiveChild();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
