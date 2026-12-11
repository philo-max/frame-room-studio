import { openDB, type DBSchema } from 'idb';
import { emptyProject, type Project } from './model';
import { loadProject } from './projectDb';

export type VoiceTake = { name: string; blob: Blob };
export type EpisodeBoard = Project & { audioByShot?: Record<string, VoiceTake> };
export type Episode = { id: string; name: string; board: EpisodeBoard };
export type Series = { id: string; name: string; episodes: Episode[] };
export type StudioData = { version: 1; series: Series[] };

export function newEpisode(name: string, board: EpisodeBoard = emptyProject()): Episode {
  return { id: crypto.randomUUID(), name, board };
}

export function newSeries(name: string, board?: EpisodeBoard): Series {
  return { id: crypto.randomUUID(), name, episodes: [newEpisode('第 1 集', board)] };
}

interface StudioDatabase extends DBSchema {
  workspace: { key: 'active'; value: StudioData };
}

function check(data: StudioData): StudioData {
  if (data?.version !== 1 || !Array.isArray(data.series)) throw new Error('制作台工程版本或数据格式不受支持。');
  return data;
}

export function createStudioStore(name = 'manga-studio', readLegacy: () => Promise<Project | null> = loadProject) {
  const open = () => openDB<StudioDatabase>(name, 1, {
    upgrade(db) { db.createObjectStore('workspace'); },
  });
  return {
    async load(): Promise<StudioData> {
      const db = await open();
      try {
        const existing = await db.get('workspace', 'active');
        if (existing !== undefined) return check(existing);
        const legacy = await readLegacy();
        const initial: StudioData = { version: 1, series: legacy ? [newSeries('已迁移的分镜项目', legacy)] : [] };
        const tx = db.transaction('workspace', 'readwrite');
        const current = await tx.store.get('active');
        if (current === undefined) await tx.store.put(initial, 'active');
        await tx.done;
        return current === undefined ? initial : check(current);
      } finally { db.close(); }
    },
    async save(data: StudioData): Promise<void> {
      const db = await open();
      try { await db.put('workspace', check(data), 'active'); }
      finally { db.close(); }
    },
  };
}

export const studioStore = createStudioStore();