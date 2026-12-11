import 'fake-indexeddb/auto';
import { expect, test } from 'vitest';
import { createStudioStore, newSeries, newEpisode, StudioConflictError } from './studioDb';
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


test('blocks stale multi-tab overwrite via optimistic revision check', async () => {
  const dbName = crypto.randomUUID();
  const tabA = createStudioStore(dbName, async () => null);
  const tabB = createStudioStore(dbName, async () => null);
  const snapA = await tabA.load();
  const snapB = await tabB.load();
  expect(snapA.revision).toBe(0);
  expect(snapB.revision).toBe(0);

  const savedA = await tabA.save({ ...snapA, series: [newSeries('标签A')] }, snapA.revision);
  expect(savedA.revision).toBe(1);

  await expect(
    tabB.save({ ...snapB, series: [newSeries('标签B')] }, snapB.revision),
  ).rejects.toThrow(StudioConflictError);

  const latest = await tabB.load();
  expect(latest.series.map(item => item.name)).toEqual(['标签A']);
  expect(latest.revision).toBe(1);

  const savedAfterReload = await tabB.save(
    { ...latest, series: [...latest.series, newSeries('标签B')] },
    latest.revision,
  );
  expect(savedAfterReload.revision).toBe(2);
});

test('rejects corrupted version-1 legacy snapshot missing shots without initializing studio db', async () => {
  let corrupted = true;
  const store = createStudioStore(crypto.randomUUID(), async () => (
    corrupted ? ({ version: 1, assets: {}, referenceAssetIds: [] } as unknown as ReturnType<typeof emptyProject>) : addShot(emptyProject())
  ));
  await expect(store.load()).rejects.toThrow('损坏');
  corrupted = false;
  const recovered = await store.load();
  expect(recovered.series[0]?.episodes[0]?.board.shots).toHaveLength(1);
});
