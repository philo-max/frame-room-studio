import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getDesktopBridge,
  type DesktopServiceStatus,
  type PipelineAction,
  type PipelineGeneratedAudio,
  type PipelineLogEntry,
  type PipelineShotInput,
  type TtsBackend,
} from './desktopApi';
import type { EpisodeBoard } from './studioDb';

type Props = {
  project: EpisodeBoard;
  episodeKey: string;
  episodeTitle: string;
  onApplyAudio: (items: PipelineGeneratedAudio[]) => void;
  onClose: () => void;
};

async function buildShotInputs(project: EpisodeBoard): Promise<PipelineShotInput[]> {
  const sorted = [...project.shots].sort((a, b) => a.number - b.number);
  const items: PipelineShotInput[] = [];
  for (const shot of sorted) {
    const asset = shot.selectedId ? project.assets[shot.selectedId] : undefined;
    const audio = project.audioByShot?.[shot.id];
    items.push({
      id: shot.id,
      number: shot.number,
      dialogue: shot.dialogue,
      action: shot.action,
      prompt: shot.prompt,
      imageMime: asset?.mime,
      imageBytes: asset ? new Uint8Array(await asset.blob.arrayBuffer()) : undefined,
      audioName: audio?.name,
      audioBytes: audio ? new Uint8Array(await audio.blob.arrayBuffer()) : undefined,
    });
  }
  return items;
}

export default function PipelinePanel({ project, episodeKey, episodeTitle, onApplyAudio, onClose }: Props) {
  const bridge = getDesktopBridge();
  const [services, setServices] = useState<DesktopServiceStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [backend, setBackend] = useState<TtsBackend>('edge');
  const [dryRun, setDryRun] = useState(true);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<PipelineLogEntry[]>([]);
  const [error, setError] = useState('');
  const [outputVideo, setOutputVideo] = useState('');
  const [workDir, setWorkDir] = useState('');
  const [summary, setSummary] = useState('');
  const logBox = useRef<HTMLPreElement>(null);

  const refreshServices = useCallback(async () => {
    if (!bridge) return;
    setChecking(true);
    try {
      setServices(await bridge.checkServices());
    } finally {
      setChecking(false);
    }
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    void bridge.checkServices().then((result) => {
      if (alive) setServices(result);
    });
    return () => {
      alive = false;
    };
  }, [bridge]);

  useEffect(() => {
    if (!bridge) return;
    return bridge.onPipelineLog((entry) => {
      setLogs((prev) => [...prev.slice(-240), entry]);
    });
  }, [bridge]);

  useEffect(() => {
    const el = logBox.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs]);

  async function execute(action: PipelineAction) {
    if (!bridge || running) return;
    setError('');
    setSummary('');
    setOutputVideo('');

    const sorted = [...project.shots].sort((a, b) => a.number - b.number);
    if (!sorted.length) {
      setError('请先在剧集中添加至少一个镜头。');
      return;
    }

    if (action === 'full' || action === 'assemble' || action === 'comfy_i2v') {
      const missingImg = sorted.find((shot) => !shot.selectedId || !project.assets[shot.selectedId]);
      if (missingImg) {
        setError(`镜头 ${missingImg.number || '—'} 尚未选定成图，请先在右侧为该镜选图。`);
        return;
      }
    }

    if (action === 'tts' || action === 'full') {
      const hasDialogue = sorted.some((shot) => shot.dialogue.trim().length > 0);
      if (!hasDialogue) {
        setError('当前所有镜头台词均为空，请先填写至少一句台词。');
        return;
      }
    }

    setRunning(true);
    setLogs([]);
    try {
      const shots = await buildShotInputs(project);
      const res = await bridge.runPipeline({
        action,
        backend,
        dryRun: action === 'comfy_i2v' || action === 'comfy_image' || action === 'veo' ? dryRun : false,
        episodeTitle,
        episodeKey,
        shots,
      });

      if (res.workDir) setWorkDir(res.workDir);
      if (res.outputVideoPath) setOutputVideo(res.outputVideoPath);

      if (res.ok) {
        if (res.generatedAudio?.length) {
          onApplyAudio(res.generatedAudio);
        }
        const audioNote = res.generatedAudio?.length ? `，已回填 ${res.generatedAudio.length} 条单镜配音` : '';
        setSummary(res.outputVideoPath ? `成片已导出${audioNote}` : `任务完成${audioNote}`);
      } else {
        setError(res.error || '制片任务执行失败。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '制片任务调用异常。');
    } finally {
      setRunning(false);
    }
  }

  async function stopRun() {
    if (!bridge || !running) return;
    await bridge.cancelPipeline();
  }

  return (
    <div className="pipeline-backdrop" role="dialog" aria-modal="true" aria-labelledby="pipeline-title">
      <div className="pipeline-dialog">
        <header className="pipeline-head">
          <div>
            <p className="eyebrow">AUTOMATION / PIPELINE</p>
            <h2 id="pipeline-title">自动化制片管线</h2>
          </div>
          <button type="button" onClick={onClose} disabled={running} aria-label="关闭制片面板">
            关闭
          </button>
        </header>

        {!bridge ? (
          <div className="pipeline-browser-note">
            <p>当前在浏览器网页模式运行，无法直接调用本机 Python、FFmpeg 与 ComfyUI。</p>
            <p className="hint">请双击运行 Windows 桌面版「格间漫剧制作台.exe」（或运行 npm run desktop）解锁界面内一键配音与出片。</p>
          </div>
        ) : (
          <div className="pipeline-body">
            <section className="pipeline-section" aria-label="本地服务状态">
              <div className="pipeline-row-head">
                <h3>本机引擎状态</h3>
                <button type="button" onClick={() => void refreshServices()} disabled={checking || running}>
                  {checking ? '检测中…' : '刷新状态'}
                </button>
              </div>
              <div className="pipeline-badges">
                <span className="pipeline-badge" data-ok={services?.python.ok ?? false}>
                  Python {services?.python.ok ? '就绪' : '未检出'}
                </span>
                <span className="pipeline-badge" data-ok={services?.ffmpeg.ok ?? false}>
                  FFmpeg {services?.ffmpeg.ok ? '就绪' : '未检出'}
                </span>
                <span className="pipeline-badge" data-ok={services?.comfyui ?? false}>
                  ComfyUI :8188 {services?.comfyui ? '在线' : '未启动'}
                </span>
                <span className="pipeline-badge" data-ok={services?.indextts ?? false}>
                  IndexTTS :9880 {services?.indextts ? '在线' : '未启动'}
                </span>
                <span className="pipeline-badge" data-ok={services?.hasGeminiKey ?? false}>
                  Gemini Key {services?.hasGeminiKey ? '已配置' : '未配置'}
                </span>
              </div>
              <p className="hint">
                RTX 5060（8GB 显存）提醒：本地 IndexTTS 2 与 ComfyUI 请错峰运行，避免显存溢出。
              </p>
            </section>

            <section className="pipeline-section" aria-label="制片参数与操作">
              <div className="pipeline-controls">
                <label className="pipeline-select">
                  配音引擎
                  <select
                    value={backend}
                    disabled={running}
                    onChange={(e) => setBackend(e.currentTarget.value as TtsBackend)}
                  >
                    <option value="edge">Edge 神经网络中文女声（免配置推荐）</option>
                    <option value="indextts">本地 IndexTTS 2（127.0.0.1:9880）</option>
                    <option value="cosyvoice">本地 CosyVoice（127.0.0.1:50000）</option>
                    <option value="minimax">云端 MiniMax T2A v2（需 .env Key）</option>
                  </select>
                </label>

                <label className="pipeline-check">
                  <input
                    type="checkbox"
                    checked={dryRun}
                    disabled={running}
                    onChange={(e) => setDryRun(e.currentTarget.checked)}
                  />
                  ComfyUI / Veo 仅预检参数（--dry-run）
                </label>
              </div>

              <div className="pipeline-actions">
                <button type="button" className="primary" disabled={running} onClick={() => void execute('full')}>
                  {running ? '制片运行中…' : '一键配音并出片'}
                </button>
                <button type="button" disabled={running} onClick={() => void execute('tts')}>
                  批量配音并回填
                </button>
                <button type="button" disabled={running} onClick={() => void execute('assemble')}>
                  仅拼接导出 MP4
                </button>
                <button type="button" disabled={running} onClick={() => void execute('comfy_i2v')}>
                  ComfyUI 图生视频
                </button>
                <button type="button" disabled={running} onClick={() => void execute('veo')}>
                  Veo 3.1 高光视频
                </button>
                {running && (
                  <button type="button" className="pipeline-stop" onClick={() => void stopRun()}>
                    停止任务
                  </button>
                )}
              </div>
            </section>

            {error && (
              <p className="episode-audio-error" role="alert">
                {error}
              </p>
            )}

            {summary && (
              <div className="pipeline-result" role="status">
                <span>{summary}</span>
                <div className="pipeline-result-actions">
                  {outputVideo && (
                    <button type="button" className="primary" onClick={() => void bridge.openPath(outputVideo)}>
                      播放成片 MP4
                    </button>
                  )}
                  {(outputVideo || workDir) && (
                    <button
                      type="button"
                      onClick={() => void bridge.revealPath(outputVideo || workDir)}
                    >
                      打开所在目录
                    </button>
                  )}
                </div>
              </div>
            )}

            <section className="pipeline-section pipeline-log-wrap" aria-label="实时运行日志">
              <div className="pipeline-row-head">
                <h3>实时日志</h3>
                <span className="hint">{logs.length} 行</span>
              </div>
              <pre className="pipeline-log" ref={logBox}>
                {logs.length
                  ? logs.map((entry, idx) => (
                      <span key={`${entry.timestamp}-${idx}`} data-stream={entry.stream}>
                        {entry.text}
                        {'\n'}
                      </span>
                    ))
                  : '等待启动制片任务…点击上方「一键配音并出片」将自动把当前剧集分镜转为 1080p 成片。'}
              </pre>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
