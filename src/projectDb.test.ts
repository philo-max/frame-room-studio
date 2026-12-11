// @vitest-environment node
import 'fake-indexeddb/auto';
import { deleteDB, openDB } from 'idb';
import { beforeEach, describe, expect, it } from 'vitest';
import { emptyProject, type Project } from './model';
import { loadProject, saveProject } from './projectDb';

function fixture(): Project {
  return {
    version: 1,
    shots: [{
      id: 'shot', number: 17, framing: '远景', action: '挥手', dialogue: '所有人就位。', prompt: '深蓝色天空',
      referenceIds: ['asset'], candidateIds: ['asset'], selectedId: 'asset', position: { x: 418, y: -12 },
    }],
    assets: {
      asset: { id: 'asset', name: 'take.png', mime: 'image/png', blob: new Blob(['take'], { type: 'image/png' }) },
    },
    referenceAssetIds: ['asset'],
  };
}

describe('project database', () => {
  beforeEach(async () => {
    await deleteDB('manga-canvas');
  });

  it('returns null when there is no saved active project', async () => {
    expect(await loadProject()).toBeNull();
  });

  it('round-trips a complete project with binary assets in the fixed active record', async () => {
    const project = fixture();
    await saveProject(project);

    const database = await openDB('manga-canvas');
    try {
      expect(database.version).toBe(1);
      expect(await database.getAllKeys('projects')).toEqual(['active']);
    } finally {
      database.close();
    }

    const saved = await loadProject();
    expect(saved).toEqual(project);
    expect(await saved?.assets.asset?.blob.text()).toBe('take');
    expect(saved?.assets.asset?.blob.type).toBe('image/png');
  });

  it('replaces the previous snapshot rather than merging removed records', async () => {
    await saveProject(fixture());
    const replacement = emptyProject();

    await saveProject(replacement);

    expect(await loadProject()).toEqual(replacement);
  });

  it('rejects unsupported stored versions', async () => {
    const database = await openDB('manga-canvas', 1, { upgrade: (db) => db.createObjectStore('projects') });
    try {
      await database.put('projects', { ...emptyProject(), version: 2 }, 'active');
    } finally {
      database.close();
    }

    await expect(loadProject()).rejects.toThrow(/版本.*2/);
  });

  it('rejects an unsupported version before replacing a valid snapshot', async () => {
    const original = fixture();
    await saveProject(original);
    const unsupported = { ...emptyProject(), version: 2 } as unknown as Project;

    await expect(saveProject(unsupported)).rejects.toThrow(/版本.*2/);
    expect(await loadProject()).toEqual(original);
  });

  it('keeps the previous snapshot when a write fails structured cloning', async () => {
    const original = fixture();
    await saveProject(original);
    const malformed = { ...emptyProject(), assets: { corrupt: () => null } } as unknown as Project;

    await expect(saveProject(malformed)).rejects.toThrow();
    expect(await loadProject()).toEqual(original);
  });
});
