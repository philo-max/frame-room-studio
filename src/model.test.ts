import { describe, expect, it } from 'vitest';
import { addShot, emptyProject, updateShot } from './model';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('project model', () => {
  it('creates independent version 1 projects', () => {
    const first = emptyProject();
    const second = emptyProject();

    expect(first).toEqual({ version: 1, shots: [], assets: {}, referenceAssetIds: [] });
    expect(first.shots).not.toBe(second.shots);
    expect(first.assets).not.toBe(second.assets);
    expect(first.referenceAssetIds).not.toBe(second.referenceAssetIds);
  });

  it('adds a blank shot with a fresh UUID without changing the previous project', () => {
    const empty = emptyProject();
    const first = addShot(empty);
    const second = addShot(first);

    expect(empty.shots).toEqual([]);
    expect(first.shots).toHaveLength(1);
    expect(first.shots[0]).toEqual({
      id: expect.stringMatching(uuidPattern), number: 1, framing: '', action: '',
      dialogue: '', prompt: '', referenceIds: [], candidateIds: [], selectedId: null,
      position: { x: 40, y: 40 },
    });
    expect(second.shots[1]?.id).toMatch(uuidPattern);
    expect(second.shots[1]?.id).not.toBe(first.shots[0]?.id);
  });

  it('increments the highest shot number even when shots are renumbered or unsorted', () => {
    const project = addShot(addShot(emptyProject()));
    const [first, last] = project.shots;
    if (!first || !last) throw new Error('Expected two shots');

    const changed = updateShot(updateShot(project, first.id, { number: 15 }), last.id, { number: 5 });
    expect(addShot(changed).shots.map((shot) => shot.number)).toEqual([15, 5, 16]);
  });

  it('places new shots on a four-column grid in insertion order', () => {
    let project = emptyProject();
    for (let i = 0; i < 5; i++) project = addShot(project);

    expect(project.shots.map((shot) => shot.position)).toEqual([
      { x: 40, y: 40 }, { x: 360, y: 40 }, { x: 680, y: 40 }, { x: 1000, y: 40 },
      { x: 40, y: 380 },
    ]);
  });

  it('patches just the matching shot without changing its identity or the source', () => {
    const project = addShot(addShot(emptyProject()));
    const [first, second] = project.shots;
    if (!first || !second) throw new Error('Expected two shots');
    const patch = { dialogue: '出发！', position: { x: 12, y: 21 }, selectedId: 'take-1' };

    const changed = updateShot(project, first.id, patch);

    expect(changed.shots[0]).toEqual({ ...first, ...patch });
    expect(changed.shots[1]).toBe(second);
    expect(project.shots[0]?.dialogue).toBe('');
    expect(project.shots[0]?.position).toEqual({ x: 40, y: 40 });
    expect(updateShot(project, 'missing', patch)).toEqual(project);
  });
});
