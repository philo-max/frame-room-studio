import { useEffect, useRef, useState } from 'react';
import App from './App';
import { newEpisode, newSeries, StudioConflictError, studioStore, type EpisodeBoard, type Series, type StudioData } from './studioDb';
import './studio.css';

function ProjectCover({ series }: { series: Series }) {
  const blob = series.episodes
    .flatMap(({ board }) => [...board.shots].sort((a, b) => a.number - b.number).map(shot => shot.selectedId ? board.assets[shot.selectedId]?.blob : undefined))
    .find(Boolean);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const node = image.current;
    if (!blob || !node) return;
    const url = URL.createObjectURL(blob);
    node.src = url;
    return () => { node.removeAttribute('src'); URL.revokeObjectURL(url); };
  }, [blob]);
  return blob ? <img ref={image} alt="" /> : <div className="folio-card-empty" aria-hidden="true">{series.name.slice(0, 1)}</div>;
}

const locationParts = () => window.location.hash.slice(1).split('/');
const projectHref = (series: Series) => `#${series.id}/${series.episodes[0]?.id ?? ''}`;

export default function Studio() {
  const [data, setData] = useState<StudioData | null>(null);
  const dataRef = useRef<StudioData | null>(null);
  const revisionRef = useRef<number>(0);
  const [status, setStatus] = useState('正在读取');
  const [conflict, setConflict] = useState(false);
  const [route, setRoute] = useState(locationParts);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [addingEpisode, setAddingEpisode] = useState(false);
  const [episodeName, setEpisodeName] = useState('');
  const saveQueue = useRef(Promise.resolve());
  const [seriesId, episodeId] = route;
  const series = data?.series.find(record => record.id === seriesId);
  const episode = series?.episodes.find(record => record.id === episodeId) ?? series?.episodes[0];
  const nameInput = useRef<HTMLInputElement>(null);
  const episodeInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let present = true;
    studioStore.load().then(workspace => {
      if (!present) return;
      dataRef.current = workspace;
      revisionRef.current = workspace.revision ?? 0;
      setData(workspace);
      setConflict(false);
      setStatus('已保存');
    }, () => { if (present) setStatus('读取失败'); });
    const syncRoute = () => {
      setRoute(locationParts());
      setAdding(false);
      setAddingEpisode(false);
    };
    window.addEventListener('hashchange', syncRoute);
    return () => { present = false; window.removeEventListener('hashchange', syncRoute); };
  }, []);

  useEffect(() => { if (adding) nameInput.current?.focus(); }, [adding]);
  useEffect(() => { if (addingEpisode) episodeInput.current?.focus(); }, [addingEpisode]);
  useEffect(() => {
    const dirty = status === '保存中…' || status === '保存失败' || conflict;
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [status, conflict]);

  function commit(next: StudioData) {
    dataRef.current = next;
    setData(next);
    setStatus('保存中…');
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        const saved = await studioStore.save(next, revisionRef.current);
        revisionRef.current = saved.revision ?? revisionRef.current + 1;
        setConflict(false);
        if (dataRef.current === next) setStatus('已保存');
      } catch (error) {
        if (error instanceof StudioConflictError) {
          setConflict(true);
          setStatus('保存冲突');
          return;
        }
        if (dataRef.current === next) setStatus('保存失败');
      }
    });
  }

  function reloadLatest() {
    setStatus('正在读取');
    saveQueue.current = saveQueue.current.then(async () => {
      try {
        const latest = await studioStore.load();
        dataRef.current = latest;
        revisionRef.current = latest.revision ?? 0;
        setData(latest);
        setConflict(false);
        setStatus('已保存');
      } catch {
        setStatus('读取失败');
      }
    });
  }

  function updateSeries(id: string, edit: (series: Series) => Series) {
    const current = dataRef.current;
    if (current) commit({ ...current, series: current.series.map(item => item.id === id ? edit(item) : item) });
  }

  function updateBoard(projectId: string, id: string, board: EpisodeBoard) {
    updateSeries(projectId, project => ({ ...project, episodes: project.episodes.map(item => item.id === id ? { ...item, board } : item) }));
  }

  function createProject() {
    const label = name.trim();
    const current = dataRef.current;
    if (!label || !current) return;
    const item = newSeries(label);
    commit({ ...current, series: [...current.series, item] });
    setName('');
    setAdding(false);
    window.location.hash = projectHref(item);
  }

  function createEpisode(project: Series) {
    const label = episodeName.trim();
    if (!label) return;
    const item = newEpisode(label);
    updateSeries(project.id, value => ({ ...value, episodes: [...value.episodes, item] }));
    setEpisodeName('');
    setAddingEpisode(false);
    window.location.hash = `#${project.id}/${item.id}`;
  }

  function showEpisodeForm(project: Series) {
    setEpisodeName(`第 ${project.episodes.length + 1} 集`);
    setAddingEpisode(true);
  }

  const retry = () => { if (dataRef.current) commit(dataRef.current); };

  if (series && episode) return <div className="studio-workbench">
    <header className="studio-bar">
      <a href="#" className="studio-back" aria-label="返回项目首页">← 项目集</a>
      <div className="studio-breadcrumb"><span>{series.name}</span><span aria-hidden="true">/</span><span>{episode.name}</span></div>
      <div className="studio-offline">LOCAL / STUDIO</div>
    </header>
    {conflict && <div className="studio-conflict" role="alert"><span>检测到其他标签页已保存更新，已阻止覆盖。</span><button type="button" onClick={reloadLatest}>重新载入最新数据</button></div>}
    <div className="studio-workbody">
      <aside className="studio-episode-nav" aria-label="剧集">
        <p className="eyebrow">EPISODES</p><h2>剧集</h2>
        <nav>{series.episodes.map((item, index) => <a key={item.id} href={`#${series.id}/${item.id}`} aria-current={item.id === episode.id ? 'page' : undefined}>
          <span className="studio-episode-index">{String(index + 1).padStart(2, '0')}</span><span>{item.name}</span>
        </a>)}</nav>
        {addingEpisode ? <form className="studio-episode-form" onSubmit={event => { event.preventDefault(); createEpisode(series); }}>
          <label htmlFor="episode-name">剧集名称</label><input ref={episodeInput} id="episode-name" maxLength={60} required value={episodeName} onChange={event => setEpisodeName(event.target.value)} />
          <button className="primary" type="submit" disabled={!episodeName.trim()}>保存剧集</button><button type="button" onClick={() => setAddingEpisode(false)}>取消</button>
        </form> : <button className="studio-add-episode" onClick={() => showEpisodeForm(series)}>＋ 新建剧集</button>}
      </aside>
      <section className="studio-editor" aria-label="分集制作台"><App key={`${series.id}/${episode.id}`} episodeKey={`${series.id}_${episode.id}`} episodeTitle={`${series.name} - ${episode.name}`} project={episode.board} onChange={board => updateBoard(series.id, episode.id, board)} status={status} /></section>
    </div>
  </div>;

  return <main className="folio">
    <header className="folio-header"><div className="folio-brand"><span aria-hidden="true">格</span> 格间<span className="folio-brand-en">/ FRAME ROOM</span></div>
      <div className="folio-local"><i aria-hidden="true" /> 本地工作区</div></header>
    <div className="folio-page">
      <section className="folio-hero" aria-labelledby="folio-title"><div>
        <p className="folio-kicker">WORKSPACE&nbsp; / &nbsp;项目档案</p>
        <h1 id="folio-title">漫剧制作台<span>。</span></h1>
        <p className="folio-intro">从第一张定妆图，到最后一句对白。<br />把一集一集的故事，做成一格一格的镜头。</p>
        <button className="folio-create" disabled={!data} onClick={() => { setName(''); setAdding(true); }}>＋ 新建项目</button>
      </div><div className="folio-art" aria-hidden="true"><span>01 / STORY</span><span>02 / FRAME</span><span>03 / VOICE</span><i /></div></section>
      {adding && <form className="folio-form" aria-label="新建项目" onSubmit={event => { event.preventDefault(); createProject(); }}>
        <label htmlFor="project-name">项目名称</label><input ref={nameInput} id="project-name" maxLength={80} required placeholder="例如：晨光来信" value={name} onChange={event => setName(event.target.value)} />
        <button className="folio-create" type="submit" disabled={!name.trim()}>创建项目</button><button type="button" onClick={() => setAdding(false)}>取消</button>
      </form>}
      <section className="folio-shelf" aria-labelledby="projects-heading">
        <div className="folio-shelf-head"><h2 id="projects-heading">我的项目 <span>{String(data?.series.length ?? 0).padStart(2, '0')}</span></h2><span role="status">{status}</span></div>
        {status === '读取失败' && <p role="alert">项目数据读取失败，刷新前请确认浏览器允许本地存储。</p>}
        {conflict && <div className="studio-conflict" role="alert"><span>检测到其他标签页已保存更新，已阻止覆盖。</span><button type="button" onClick={reloadLatest}>重新载入最新数据</button></div>}
        {status === '保存失败' && <button onClick={retry}>重试保存</button>}
        {data && data.series.length === 0 && <p className="folio-empty">这里还没有项目。新建一个，从故事的第一镜开始。</p>}
        <div className="folio-grid">{data?.series.map(project => {
          const shots = project.episodes.flatMap(({ board }) => board.shots);
          const ready = project.episodes.reduce((sum, { board }) => sum + board.shots.filter(shot => shot.selectedId && board.assets[shot.selectedId]).length, 0);
          return <a className="folio-card" key={project.id} href={projectHref(project)}>
            <div className="folio-card-cover"><ProjectCover series={project} /></div>
            <div className="folio-card-label"><h3>{project.name}</h3><span aria-hidden="true">↗</span></div>
            <p>{project.episodes.length} 集 · {ready} / {shots.length} 镜已选图</p>
          </a>;
        })}</div>
      </section>
    </div>
  </main>;
}