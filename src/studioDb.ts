import { openDB, type DBSchema } from 'idb';
import { emptyProject, type Project } from './model';
import { loadProject } from './projectDb';

export type VoiceTake = { name: string; blob: Blob };
export type EpisodeBoard = Project & { audioByShot?: Record<string, VoiceTake> };
export type Episode = { id: string; name: string; board: EpisodeBoard };
export type Series = { id: string; name: string; episodes: Episode[] };
export type StudioData = { version: 1; revision?: number; series: Series[] };

export class StudioConflictError extends Error {
  constructor(message = '检测到其他标签页已保存更新，已阻止覆盖，请重新载入最新数据。') {
    super(message);
    this.name = 'StudioConflictError';
  }
}

export function newEpisode(name: string, board: EpisodeBoard = emptyProject()): Episode {
  return { id: crypto.randomUUID(), name, board };
}

export function newSeries(name: string, board?: EpisodeBoard): Series {
  return { id: crypto.randomUUID(), name, episodes: [newEpisode('第 1 集', board)] };
}

interface StudioDatabase extends DBSchema {
  workspace: { key: 'active'; value: StudioData };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkBoard(board: unknown): EpisodeBoard {
  if (
    !isRecord(board) ||
    board.version !== 1 ||
    !Array.isArray(board.shots) ||
    !Array.isArray(board.referenceAssetIds) ||
    !isRecord(board.assets)
  ) {
    throw new Error('制作台分镜数据格式不受支持或已损坏。');
  }
  return board as EpisodeBoard;
}

function check(data: StudioData): StudioData {
  if (!isRecord(data) || data.version !== 1 || !Array.isArray(data.series)) {
    throw new Error('制作台工程版本或数据格式不受支持。');
  }
  for (const series of data.series) {
    if (!isRecord(series) || typeof series.id !== 'string' || typeof series.name !== 'string' || !Array.isArray(series.episodes)) {
      throw new Error('制作台项目结构已损坏。');
    }
    for (const episode of series.episodes) {
      if (!isRecord(episode) || typeof episode.id !== 'string' || typeof episode.name !== 'string') {
        throw new Error('制作台剧集结构已损坏。');
      }
      checkBoard(episode.board);
    }
  }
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
        const checkedLegacy = legacy ? checkBoard(legacy) : null;
        const initial: StudioData = { version: 1, revision: 0, series: checkedLegacy ? [newSeries('已迁移的分镜项目', checkedLegacy)] : [] };
        const tx = db.transaction('workspace', 'readwrite');
        const current = await tx.store.get('active');
        if (current === undefined) await tx.store.put(initial, 'active');
        await tx.done;
        return current === undefined ? initial : check(current);
      } finally { db.close(); }
    },
    async save(data: StudioData, expectedRevision?: number): Promise<StudioData> {
      const validated = check(data);
      const db = await open();
      try {
        const tx = db.transaction('workspace', 'readwrite');
        const current = await tx.store.get('active');
        const currentRevision = current?.revision ?? 0;
        if (expectedRevision !== undefined && current !== undefined && currentRevision !== expectedRevision) {
          await tx.done;
          throw new StudioConflictError();
        }
        const next: StudioData = { ...validated, revision: currentRevision + 1 };
        await tx.store.put(next, 'active');
        await tx.done;
        return next;
      } finally { db.close(); }
    },
  };
}

export const studioStore = createStudioStore();