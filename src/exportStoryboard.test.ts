// @vitest-environment node
import csvParser from 'csv-parser';
import JSZip from 'jszip';
import { Buffer } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildStoryboardZip } from './exportStoryboard';
import { emptyProject, type Asset, type Project, type Shot } from './model';

const png: Asset = { id: 'png', name: 'ignored.png', mime: 'image/png', blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }) };
const jpeg: Asset = { id: 'jpeg', name: 'ignored.jpeg', mime: 'image/jpeg', blob: new Blob([new Uint8Array([255, 216, 255, 217])], { type: 'image/jpeg' }) };
const decode = async (_blob: Blob) => {};

function shot(number: number, asset: Asset = png, patch: Partial<Shot> = {}): Shot {
  return {
    id: `shot-${number}`, number, framing: '', action: '', dialogue: '画面台词', prompt: '',
    referenceIds: [], candidateIds: [asset.id], selectedId: asset.id, position: { x: 0, y: 0 },
    ...patch,
  };
}

function project(...shots: Shot[]): Project {
  return { ...emptyProject(), shots, assets: { [png.id]: png, [jpeg.id]: jpeg } };
}

async function parseCsv(bytes: Uint8Array) {
  const parser = csvParser({ strict: true });
  const rows: Record<string, string>[] = [];
  const headers: string[] = [];
  const parsed = new Promise<{ headers: string[]; rows: Record<string, string>[] }>((resolve, reject) => {
    parser.on('headers', (fields: string[]) => headers.push(...fields));
    parser.on('data', (row: Record<string, string>) => rows.push(row));
    parser.on('error', reject);
    parser.on('end', () => resolve({ headers, rows }));
  });
  parser.end(Buffer.from(bytes));
  return parsed;
}

afterEach(() => vi.unstubAllGlobals());

describe('storyboard export', () => {
  it('writes a sorted UTF-8 CSV and the original bytes of the selected PNG and JPEG', async () => {
    const dialogue = '她说,"出发！"\n下一句\r\n再一句';
    const board = project(shot(10, jpeg), shot(2, png, { dialogue: `  ${dialogue}  `, candidateIds: ['jpeg', 'png'] }));
    const output = await buildStoryboardZip(board, decode);
    const zip = await JSZip.loadAsync(await output.arrayBuffer());
    const csv = zip.file('storyboard.csv');
    if (!csv) throw new Error('Missing root CSV');

    expect(output).toBeInstanceOf(Blob);
    expect(Object.values(zip.files).filter((file) => !file.dir).map((file) => file.name).sort()).toEqual([
      'images/002.png', 'images/010.jpg', 'storyboard.csv',
    ]);
    expect(await parseCsv(await csv.async('uint8array'))).toEqual({
      headers: ['镜头编号', '解说台词', '图片文件名'],
      rows: [
        { 镜头编号: '2', 解说台词: dialogue, 图片文件名: '002.png' },
        { 镜头编号: '10', 解说台词: '画面台词', 图片文件名: '010.jpg' },
      ],
    });
    expect(await zip.file('images/002.png')?.async('uint8array')).toEqual(new Uint8Array([137, 80, 78, 71]));
    expect(await zip.file('images/010.jpg')?.async('uint8array')).toEqual(new Uint8Array([255, 216, 255, 217]));
    expect(board.shots.map((item) => item.number)).toEqual([10, 2]);
  });

  it('uses createImageBitmap on the selected Blob and releases the decoded bitmap by default', async () => {
    const close = vi.fn();
    const bitmapDecode = vi.fn(async (_blob: Blob) => ({ close }));
    vi.stubGlobal('createImageBitmap', bitmapDecode);

    await buildStoryboardZip(project(shot(1)), undefined);

    expect(bitmapDecode).toHaveBeenCalledExactlyOnceWith(png.blob);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('rejects an empty project', async () => {
    await expect(buildStoryboardZip(emptyProject(), decode)).rejects.toThrow(/没有.*镜头/);
  });

  it.each([0, -2, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid shot number %s', async (number) => {
    await expect(buildStoryboardZip(project(shot(number)), decode)).rejects.toThrow(/镜头编号.*正整数/);
  });

  it('rejects duplicate numbers', async () => {
    await expect(buildStoryboardZip(project(shot(3), shot(3, jpeg, { id: 'duplicate' })), decode)).rejects.toThrow(/镜头编号.*3.*重复/);
  });

  it.each([
    { selectedId: null },
    { selectedId: 'jpeg' },
    { selectedId: 'ghost', candidateIds: ['ghost'] },
  ])('rejects a missing or unusable candidate selection (%o)', async (patch) => {
    await expect(buildStoryboardZip(project(shot(4, png, patch)), decode)).rejects.toThrow(/镜头 4.*候选图/);
  });

  it('rejects a whitespace-only dialogue', async () => {
    await expect(buildStoryboardZip(project(shot(2, png, { dialogue: ' \t\r\n ' })), decode)).rejects.toThrow(/镜头 2.*台词/);
  });

  it('rejects the whole export if even one selected candidate fails decoding', async () => {
    const failOnJpeg = async (blob: Blob) => {
      if (blob === jpeg.blob) throw new Error('bad image');
    };

    await expect(buildStoryboardZip(project(shot(1), shot(2, jpeg)), failOnJpeg)).rejects.toThrow(/镜头 2.*候选图.*损坏/);
  });
});
