import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Background, ReactFlow } from '@xyflow/react';
import type { Node, NodeProps, ReactFlowInstance } from '@xyflow/react';
import { addShot, updateShot } from './model';
import type { Asset, Shot } from './model';
import type { PipelineGeneratedAudio } from './desktopApi';
import PipelinePanel from './PipelinePanel';
import type { EpisodeBoard } from './studioDb';
import './episode.css';

type ShotPatch = Partial<Omit<Shot, 'id'>>;
type ShotEdit = ShotPatch | ((shot: Shot) => ShotPatch);
type ShotAudio = NonNullable<EpisodeBoard['audioByShot']>[string];
type VoiceFeedback = { kind: 'pending' | 'error'; message: string };
type VoiceActions = { feedback?: VoiceFeedback; upload: (file: File) => void; remove: () => void };

type Card = Node<{ shot: Shot; asset?: Asset; active: boolean; open: () => void }, 'shot'>;

function Picture({ asset, alt }: { asset: Asset; alt: string }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const node = image.current;
    if (!node) return;
    const url = URL.createObjectURL(asset.blob);
    node.src = url;
    return () => { node.removeAttribute('src'); URL.revokeObjectURL(url); };
  }, [asset.blob]);
  return <img ref={image} alt={alt} draggable={false} />;
}

function ShotCard({ data: { shot, asset, active, open } }: NodeProps<Card>) {
  return <article className="shot-card" data-testid={`镜头卡-${shot.number}`} data-selected={active}>
    <header className="shot-head"><span>镜头 {shot.number || '—'}</span>
      <button type="button" className="nodrag nopan" aria-label={`编辑镜头 ${shot.number}`} onClick={open}>编辑</button>
    </header>
    <div className="shot-image">{asset ? <Picture asset={asset} alt="已选成图" /> : '等待选图'}</div>
    <p className="shot-caption" title={shot.dialogue}>{shot.dialogue || '尚未填写台词'}</p>
    <footer className="shot-footer">{shot.referenceIds.length} 张参考 · {shot.candidateIds.length} 张候选</footer>
  </article>;
}

const nodeTypes = { shot: ShotCard };
const fields = [['framing', '景别'], ['action', '动作'], ['dialogue', '台词'], ['prompt', '提示词']] as const;
const imageType = (file: File): Asset['mime'] | undefined => {
  if (file.type === 'image/png' || file.type === 'image/jpeg') return file.type;
  if (!file.type && /\.png$/i.test(file.name)) return 'image/png';
  if (!file.type && /\.jpe?g$/i.test(file.name)) return 'image/jpeg';
};

async function readAsset(file: File): Promise<Asset> {
  const mime = imageType(file);
  if (!mime) throw new Error(`「${file.name}」格式不受支持，请选择 PNG 或 JPEG。`);
  const blob = file.slice(0, file.size, mime);
  try {
    const bytes = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
    const signature = mime === 'image/png' ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
    if (!signature.every((byte, index) => bytes[index] === byte)) throw new Error('Image signature mismatch');
    const bitmap = await createImageBitmap(blob);
    bitmap.close();
    return { id: crypto.randomUUID(), name: file.name, mime, blob };
  } catch {
    throw new Error(`「${file.name}」损坏或不可读取，请换一张图片。`);
  }
}

function Upload({ title, upload }: { title: string; upload: (files: File[]) => void }) {
  return <label className="upload">＋ {title}<input aria-label={title} type="file" multiple accept="image/png,image/jpeg,.png,.jpg,.jpeg" onChange={event => {
    upload(Array.from(event.currentTarget.files ?? []));
    event.currentTarget.value = '';
  }} /></label>;
}

const audioType = (file: File): 'audio/mpeg' | 'audio/wav' | undefined => {
  if (/\.mp3$/i.test(file.name) && (!file.type || file.type === 'audio/mpeg' || file.type === 'audio/mp3')) return 'audio/mpeg';
  if (/\.wav$/i.test(file.name) && (!file.type || file.type === 'audio/wav' || file.type === 'audio/wave' || file.type === 'audio/x-wav')) return 'audio/wav';
};

async function readAudio(file: File): Promise<ShotAudio> {
  const mime = audioType(file);
  if (!mime || !file.size) throw new Error(`「${file.name}」不是有效的 MP3 或 WAV 文件。`);
  const blob = file.slice(0, file.size, mime);
  await new Promise<void>((resolve, reject) => {
    const probe = document.createElement('audio');
    const url = URL.createObjectURL(blob);
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('Audio timeout'));
    }, 8_000);
    function cleanup() {
      window.clearTimeout(timer);
      probe.onloadedmetadata = null;
      probe.onerror = null;
      probe.removeAttribute('src');
      probe.load();
      URL.revokeObjectURL(url);
    }
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      const valid = Number.isFinite(probe.duration) && probe.duration > 0;
      cleanup();
      if (valid) resolve();
      else reject(new Error('Invalid audio duration'));
    };
    probe.onerror = () => {
      cleanup();
      reject(new Error('Audio decode error'));
    };
    probe.src = url;
    probe.load();
  });
  return { name: file.name, blob };
}

function AudioPreview({ audio, suppressAlert }: { audio: ShotAudio; suppressAlert?: boolean }) {
  const player = useRef<HTMLAudioElement>(null);
  const [failed, setFailed] = useState<Blob | null>(null);
  useEffect(() => {
    const node = player.current;
    if (!node) return;
    const url = URL.createObjectURL(audio.blob);
    const onError = () => setFailed(audio.blob);
    node.addEventListener('error', onError);
    node.src = url;
    return () => {
      node.removeEventListener('error', onError);
      node.pause();
      node.removeAttribute('src');
      node.load();
      URL.revokeObjectURL(url);
    };
  }, [audio.blob]);

  return <>
    <p className="episode-audio-name" title={audio.name}>{audio.name}</p>
    <audio controls preload="metadata" ref={player} aria-label={`试听配音：${audio.name}`} />
    {!suppressAlert && failed === audio.blob && <p className="episode-audio-error" role="alert">浏览器未能播放这段配音，请换用可播放的 MP3 或 WAV 文件。</p>}
  </>;
}

function ShotVoice({ audio, voice }: { audio?: ShotAudio; voice: VoiceActions }) {
  const hasAlert = voice.feedback?.kind === 'error';
  return <section className="episode-voice" aria-label="外部配音">
    <h3>外部配音</h3>
    {audio ? <AudioPreview audio={audio} suppressAlert={hasAlert} /> : <p className="hint">上传 MP3 或 WAV，在这里试听当前镜头的配音。</p>}
    <div className="episode-audio-actions">
      <label className="upload">{audio ? '替换配音' : '＋ 上传外部配音'}<input aria-label="上传外部配音" type="file" accept="audio/mpeg,audio/wav,audio/x-wav,.mp3,.wav" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) voice.upload(file);
      }} /></label>
      {audio && <button type="button" onClick={voice.remove}>移除配音</button>}
    </div>
    {voice.feedback?.kind === 'pending' && <p className="hint">{voice.feedback.message}</p>}
    {voice.feedback?.kind === 'error' && <p className="episode-audio-error" role="alert">{voice.feedback.message}</p>}
  </section>;
}

function Inspector({ shot, project, change, upload, voice }: { shot: Shot; project: EpisodeBoard; change: (patch: ShotEdit) => void; upload: (files: File[]) => void; voice: VoiceActions }) {
  return <>
    <h2>镜头 {shot.number || '—'}</h2>
    <p className="hint">按镜号出片，拖动位置不影响顺序。</p>
    <div className="form">
      <label className="field">镜号<input type="number" min="1" step="1" value={shot.number || ''} onChange={e => change({ number: Number(e.currentTarget.value) })} /></label>
      {fields.map(([key, label]) => <label className="field" key={key}>{label}{key === 'framing'
        ? <input value={shot[key]} onChange={e => change({ [key]: e.currentTarget.value })} />
        : <textarea value={shot[key]} onChange={e => change({ [key]: e.currentTarget.value })} />}</label>)}
    </div>
    <ShotVoice audio={project.audioByShot?.[shot.id]} voice={voice} />
    <h3>镜头参考</h3>
    <div className="asset-list">{project.referenceAssetIds.map(id => {
      const asset = project.assets[id];
      return asset && <label className="asset-row" key={id}><input type="checkbox" checked={shot.referenceIds.includes(id)} onChange={e => {
        const checked = e.currentTarget.checked;
        change(current => ({ referenceIds: checked ? [...new Set([...current.referenceIds, id])] : current.referenceIds.filter(item => item !== id) }));
      }} />
        <Picture asset={asset} alt="" /><span>{asset.name}</span></label>;
    })}</div>
    {!project.referenceAssetIds.length && <p className="hint">在左侧上传后即可引用。</p>}
    <h3>候选图</h3><Upload title="上传候选图" upload={upload} />
    <div className="asset-list">{shot.candidateIds.map(id => {
      const asset = project.assets[id];
      return asset && <label className="asset-row" key={id}><input type="radio" name="candidate" checked={shot.selectedId === id} onChange={() => change({ selectedId: id })} />
        <Picture asset={asset} alt="" /><span>{asset.name}</span></label>;
    })}</div>
    {!shot.candidateIds.length && <p className="hint">上传 PNG 或 JPEG，选择一张作为成图。</p>}
  </>;
}

function ShotList({ shots, project, selected, open }: { shots: Shot[]; project: EpisodeBoard; selected: string | null; open: (id: string) => void }) {
  return <ol className="episode-shot-list">
    {shots.map(shot => {
      const image = shot.selectedId ? project.assets[shot.selectedId] : undefined;
      return <li key={shot.id}>
        <button className="episode-shot-row" type="button" data-testid={`镜头卡-${shot.number}`} aria-label={`编辑镜头 ${shot.number}`} aria-pressed={shot.id === selected} onClick={() => open(shot.id)}>
          <span className="shot-image episode-shot-thumb">{image ? <Picture asset={image} alt="已选成图" /> : '等待选图'}</span>
          <span className="episode-shot-copy">
            <span className="episode-shot-number">镜头 {shot.number || '—'}</span>
            <span className="episode-shot-dialogue">{shot.dialogue || '尚未填写台词'}</span>
            <span className="episode-shot-meta">{shot.candidateIds.length} 张候选 · {project.audioByShot?.[shot.id] ? '已添加配音' : '待配音'}</span>
          </span>
          <span className="episode-shot-arrow" aria-hidden="true">›</span>
        </button>
      </li>;
    })}
  </ol>;
}

function ShotMonitor({ shot, asset }: { shot: Shot; asset?: Asset }) {
  return <figure className="episode-monitor" aria-label="当前镜头画面">
    <div className="episode-monitor-screen">
      {asset ? <Picture asset={asset} alt={`镜头 ${shot.number || '—'} 成图预览`} /> : <div className="episode-monitor-empty"><span>FRAME {String(shot.number || 0).padStart(2, '0')}</span><p>尚未选定成图，可在右侧上传候选图后勾选</p></div>}
    </div>
    <figcaption className="episode-monitor-meta">
      <span className="episode-shot-number">镜头 {shot.number || '—'}{shot.framing ? ` · ${shot.framing}` : ''}</span>
      <span className="episode-monitor-caption">{shot.dialogue || '尚未填写台词'}</span>
      <span className="episode-monitor-file">{asset ? `已选：${asset.name}` : '待选图'}</span>
    </figcaption>
  </figure>;
}

export default function App({ project, onChange, status, episodeKey = 'default', episodeTitle = '当前剧集' }: { project: EpisodeBoard; onChange: (project: EpisodeBoard) => void; status: string; episodeKey?: string; episodeTitle?: string }) {
  const current = useRef(project);
  const pending = useRef(new WeakSet<EpisodeBoard>());
  const publish = useRef(onChange);
  const mounted = useRef(false);
  const voiceToken = useRef<Record<string, number>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [exporting, setExporting] = useState(false);
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const [view, setView] = useState<'list' | 'canvas'>('list');
  const [drag, setDrag] = useState<{ id: string; position: Shot['position'] } | null>(null);
  const [voiceState, setVoiceState] = useState<Record<string, VoiceFeedback>>({});
  const flow = useRef<ReactFlowInstance<Card>>(null);
  const canvas = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => { publish.current = onChange; }, [onChange]);
  useLayoutEffect(() => {
    // A parent render may acknowledge an earlier change while a later one is queued.
    if (project !== current.current && pending.current.has(project)) return;
    current.current = project;
    pending.current = new WeakSet();
  }, [project]);

  function commit(next: EpisodeBoard) {
    if (!mounted.current || next === current.current) return;
    current.current = next;
    pending.current.add(next);
    publish.current(next);
  }

  function changeView(next: 'list' | 'canvas') {
    if (view === next) return;
    flow.current = null;
    setDrag(null);
    setView(next);
  }

  const { shots, assets } = project;
  const activeShot = shots.find(shot => shot.id === selected);
  const sortedShots = useMemo(() => [...shots].sort((a, b) => a.number - b.number), [shots]);
  const previewShot = activeShot ?? sortedShots[0];
  const previewAsset = previewShot?.selectedId ? assets[previewShot.selectedId] : undefined;
  const nodes = useMemo<Card[]>(() => view === 'canvas' ? shots.map(shot => ({
    id: shot.id, type: 'shot', position: drag?.id === shot.id ? drag.position : shot.position, dragHandle: '.shot-head',
    data: { shot, asset: shot.selectedId ? assets[shot.selectedId] : undefined, active: shot.id === selected, open: () => { setSelected(shot.id); setMessage(''); } },
  })) : [], [view, shots, assets, selected, drag]);

  function createShot() {
    const before = current.current;
    const next = addShot(before);
    const shot = next.shots.at(-1);
    if (!shot || next === before) return;
    commit(next);
    setSelected(shot.id);
    setMessage('');
    const instance = flow.current;
    if (instance) {
      const { x, y, zoom } = instance.getViewport();
      const area = canvas.current;
      if (area && (x + shot.position.x * zoom < 0 || y + shot.position.y * zoom < 0 || x + (shot.position.x + 268) * zoom > area.clientWidth || y + (shot.position.y + 240) * zoom > area.clientHeight)) {
        void instance.setCenter(shot.position.x + 134, shot.position.y + 120, { zoom, duration: 180 });
      }
    }
  }

  function patchShot(id: string, edit: ShotEdit) {
    const before = current.current;
    const shot = before.shots.find(item => item.id === id);
    if (!shot) return;
    commit(updateShot(before, id, typeof edit === 'function' ? edit(shot) : edit));
    setMessage('');
  }

  function setShotAudio(id: string, audio?: ShotAudio) {
    const before = current.current;
    if (!before.shots.some(shot => shot.id === id)) return;
    const audioByShot = { ...before.audioByShot };
    if (audio) audioByShot[id] = audio;
    else delete audioByShot[id];
    commit({ ...before, audioByShot });
  }

  function setShotVoiceState(shotId: string, feedback?: VoiceFeedback) {
    setVoiceState(prev => {
      if (!feedback) {
        if (!(shotId in prev)) return prev;
        const next = { ...prev };
        delete next[shotId];
        return next;
      }
      return { ...prev, [shotId]: feedback };
    });
  }

  async function uploadVoice(shotId: string, file: File) {
    const token = (voiceToken.current[shotId] ?? 0) + 1;
    voiceToken.current[shotId] = token;
    setShotVoiceState(shotId, { kind: 'pending', message: `正在校验「${file.name}」…` });
    try {
      const audio = await readAudio(file);
      if (!mounted.current || voiceToken.current[shotId] !== token) return;
      setShotVoiceState(shotId);
      setShotAudio(shotId, audio);
    } catch (error) {
      if (!mounted.current || voiceToken.current[shotId] !== token) return;
      const hasExisting = Boolean(current.current.audioByShot?.[shotId]);
      const fallback = hasExisting
        ? `浏览器未能播放「${file.name}」，已保留原有配音。`
        : `浏览器未能播放「${file.name}」，请换用可播放的 MP3 或 WAV 文件。`;
      const text = error instanceof Error && error.message.startsWith('「') ? error.message : fallback;
      setShotVoiceState(shotId, { kind: 'error', message: text });
    }
  }

  function clearVoice(shotId: string) {
    voiceToken.current[shotId] = (voiceToken.current[shotId] ?? 0) + 1;
    setShotVoiceState(shotId);
    setShotAudio(shotId);
  }

  function applyPipelineAudio(items: PipelineGeneratedAudio[]) {
    if (!items.length) return;
    const before = current.current;
    const audioByShot = { ...before.audioByShot };
    let changed = false;
    for (const item of items) {
      if (!before.shots.some(shot => shot.id === item.shotId)) continue;
      const mime = /\.mp3$/i.test(item.name) ? 'audio/mpeg' : 'audio/wav';
      const bytes = new Uint8Array(item.bytes);
      audioByShot[item.shotId] = { name: item.name, blob: new Blob([bytes], { type: mime }) };
      changed = true;
    }
    if (changed) commit({ ...before, audioByShot });
  }

  async function upload(files: File[], shotId?: string) {
    if (!files.length) return;
    setMessage('');
    const entries: Asset[] = [];
    try {
      for (const file of files) entries.push(await readAsset(file));
    } catch (error) {
      if (mounted.current) setMessage(error instanceof Error ? error.message : '图片读取失败。');
      return;
    }
    if (!mounted.current) return;
    const before = current.current;
    const ids = entries.map(asset => asset.id);
    const next = { ...before, assets: { ...before.assets, ...Object.fromEntries(entries.map(asset => [asset.id, asset])) } };
    if (shotId) {
      const shot = before.shots.find(item => item.id === shotId);
      if (!shot) return;
      commit(updateShot(next, shotId, { candidateIds: [...shot.candidateIds, ...ids] }));
    } else commit({ ...next, referenceAssetIds: [...next.referenceAssetIds, ...ids] });
  }

  async function exportProject() {
    const snapshot = current.current;
    setExporting(true);
    setMessage('');
    try {
      const { buildStoryboardZip } = await import('./exportStoryboard');
      const zip = await buildStoryboardZip(snapshot);
      const url = URL.createObjectURL(zip);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'storyboard.zip';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '导出失败，请重试。');
    } finally { setExporting(false); }
  }

  return <div className="app studio-episode">
    <header className="topbar">
      <div className="episode-view-switch" role="group" aria-label="集内视图">
        <button type="button" aria-pressed={view === 'list'} onClick={() => changeView('list')}>分镜列表</button>
        <button type="button" aria-pressed={view === 'canvas'} onClick={() => changeView('canvas')}>无限画布</button>
      </div>
      <div className="toolbar"><span className="save" role="status">{status}</span>{status === '保存失败' && <button type="button" onClick={() => publish.current(current.current)}>重试保存</button>}
        <button type="button" onClick={createShot}>添加镜头</button><button type="button" disabled={!shots.length} onClick={() => setPipelineOpen(true)}>制片管线</button><button type="button" className="primary" disabled={exporting || !shots.length} onClick={() => void exportProject()}>{exporting ? '正在打包…' : '导出分镜'}</button></div>
    </header>
    <div className="workspace">
      <aside className="panel library" aria-label="参考素材"><p className="eyebrow">01 / ASSETS</p><h2>参考素材</h2><p className="hint">一份素材，可供多个镜头引用。</p>
        <Upload title="上传参考图" upload={files => void upload(files)} />
        <div className="asset-list">{project.referenceAssetIds.map(id => {
          const asset = assets[id];
          return asset && <div className="asset-row library-row" key={id}><Picture asset={asset} alt="" /><span>{asset.name}</span></div>;
        })}</div>
      </aside>
      <section className="stage" aria-label={view === 'list' ? '分镜列表' : '无限画布'}>
        <div className="stage-bar"><span>02 / {view === 'list' ? '镜号顺序' : '分镜画布'} · {shots.length} 镜</span>
          {view === 'canvas' && <button type="button" disabled={!nodes.length} onClick={() => void flow.current?.fitView({ padding: '32px', maxZoom: 1 })}>适应画布</button>}
        </div>
        {view === 'list' ? <div className="episode-list-stage">
          {shots.length ? <>
            {previewShot && <ShotMonitor shot={previewShot} asset={previewAsset} />}
            <ShotList shots={sortedShots} project={project} selected={selected} open={id => { setSelected(id); setMessage(''); }} />
          </> : <div className="empty"><p className="eyebrow">SCENE 01 / TAKE 01</p><h2>从第一个镜头开始</h2><p className="hint">添加镜头并填写台词，再从候选图中选出成图。</p></div>}
        </div> : <div className="flow" ref={canvas}>
          <ReactFlow<Card> nodes={nodes} nodeTypes={nodeTypes} onInit={instance => { flow.current = instance; }} fitView fitViewOptions={{ padding: '32px', maxZoom: 1 }} minZoom={.1} maxZoom={2} nodesConnectable={false} nodesFocusable={false} elementsSelectable={false} onNodeDragStart={(_, node) => { setSelected(node.id); setMessage(''); }} onNodesChange={changes => {
            for (const change of changes) if (change.type === 'position' && change.dragging && change.position) setDrag({ id: change.id, position: change.position });
          }} onNodeDragStop={(_, node) => { patchShot(node.id, { position: node.position }); setDrag(null); }}>
            <Background color="#4b4235" gap={25} />
          </ReactFlow>
          <div className="zoom-tools" aria-label="画布缩放" role="group">
            <button type="button" aria-label="放大画布" title="放大" onClick={() => void flow.current?.zoomIn()}>＋</button>
            <button type="button" aria-label="缩小画布" title="缩小" onClick={() => void flow.current?.zoomOut()}>−</button>
          </div>
          {!nodes.length && <div className="empty"><p className="eyebrow">SCENE 01 / TAKE 01</p><h2>从第一个镜头开始</h2><p className="hint">添加镜头后，可拖动镜头卡调整布局。拖动空白处平移，用滚轮缩放。</p></div>}
        </div>}
        <div className="episode-feedback" role="alert">{message}</div>
      </section>
      <aside className="panel inspector" aria-label="镜头详情"><p className="eyebrow">03 / SHOT NOTES</p>{activeShot ? <Inspector key={activeShot.id} shot={activeShot} project={project} change={patch => patchShot(activeShot.id, patch)} upload={files => void upload(files, activeShot.id)} voice={{ feedback: voiceState[activeShot.id], upload: file => void uploadVoice(activeShot.id, file), remove: () => clearVoice(activeShot.id) }} /> : <><h2>镜头详情</h2><p className="hint">打开一个镜头，在这里填写内容、选择成图并添加配音。</p></>}</aside>
    </div>
    {pipelineOpen && <PipelinePanel project={project} episodeKey={episodeKey} episodeTitle={episodeTitle} onApplyAudio={applyPipelineAudio} onClose={() => setPipelineOpen(false)} />}
  </div>;
}
