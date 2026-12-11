import 'fake-indexeddb/auto';
import { expect, test } from 'vitest';
import { createStudioStore, newSeries, newEpisode } from './studioDb';
import { addShot, emptyProject } from './model';

test('copies legacy once, including after saving an intentionally empty studio', async () => {
  const legacy = addShot(emptyProject());
  let reads = 0;
  const db = createStudioStore(crypto.randomUUID(), async () => { reads++; return legacy; });
  const migrated = await db.load();
  expect(migrated.series[0]?.episodes[0]?.board.shots).toEqual(legacy.shots);
  await db.save({ version: 1, series: [] });
  expect((await db.load()).series).toEqual([]);
  expect(reads).toBe(1);
});

test('persists independent episodes and attached audio bytes', async () => {
  const store = createStudioStore(crypto.randomUUID(), async () => null);
  const first = newSeries('晨光来信');
  const second = newSeries('海风');
  const episode = newEpisode('第二集');
  const board = addShot(episode.board);
  const shot = board.shots[0]!;
  first.episodes.push({ ...episode, board: { ...board, audioByShot: { [shot.id]: { name: '录音.wav', blob: new Blob(['wave'], { type: 'audio/wav' }) } } } });
  await store.save({ version: 1, series: [first, second] });
  const revived = await store.load();
  const sound = revived.series[0]?.episodes[1]?.board.audioByShot?.[shot.id];
  expect(sound?.name).toBe('录音.wav');
  expect(await sound?.blob.text()).toBe('wave');
  expect(revived.series[0]?.episodes[0]?.board.shots).toEqual([]);
  expect(revived.series[1]?.episodes[0]?.board.shots).toEqual([]);
});

test('concurrent first loads use the same migrated project ID', async () => {
  const legacy = addShot(emptyProject());
  const store = createStudioStore(crypto.randomUUID(), async () => legacy);
  const [a, b] = await Promise.all([store.load(), store.load()]);
  expect(a.series[0]?.id).toBe(b.series[0]?.id);
  expect(a.series[0]?.episodes[0]?.board.shots).toEqual(legacy.shots);
});

test('a failed legacy read is reported and does not initialize the database', async () => {
  let fail = true;
  const store = createStudioStore(crypto.randomUUID(), async () => {
    if (fail) throw new Error('读取错误');
    return addShot(emptyProject());
  });
  await expect(store.load()).rejects.toThrow('读取错误');
  fail = false;
  expect((await store.load()).series[0]?.episodes[0]?.board.shots).toHaveLength(1);
});