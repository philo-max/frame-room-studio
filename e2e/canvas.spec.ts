import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import JSZip from 'jszip';
import { createStudioProject } from './studio-fixtures';

test('四镜头共用参考图、保存布局并导出渲染素材', async ({ page }, info) => {
  await page.goto('/');
  await createStudioProject(page, '四镜样例');
  await page.getByRole('button', { name: '无限画布', exact: true }).click();
  const add = page.getByRole('button', { name: '添加镜头' });
  await expect(add).toBeEnabled();
  const makeImage = async (name: string, color: string) => {
    const base64 = await page.evaluate((fill) => {
      const canvas = document.createElement('canvas');
      canvas.width = 320; canvas.height = 180;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = '#fafafa';
      ctx.fillRect(130, 55, 60, 70);
      return canvas.toDataURL().split(',')[1];
    }, color);
    return { name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') };
  };
  await page.getByLabel('上传参考图').setInputFiles({ name: '损坏.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
  await expect(page.getByRole('alert')).toContainText('损坏.png');
  await expect(page.locator('.library .asset-row')).toHaveCount(0);
  await page.getByLabel('上传参考图').setInputFiles(await makeImage('定妆.png', '#e6c086'));
  await expect(page.locator('.library .asset-row')).toHaveCount(1);
  const reference = page.getByRole('checkbox', { name: '定妆.png', exact: true });
  const dialogues = ['今天的故事从一扇门开始。', '她在窗边看见了一封信。', '走廊尽头亮起一盏灯。', '她带着信走进晨光。'];
  const colors = ['#223049', '#45333f', '#984435', '#70774a'];
  for (let i = 0; i < 4; i++) {
    await add.click();
    await page.getByLabel('台词', { exact: true }).fill(dialogues[i]);
    if (i < 2) await reference.check();
    await page.getByLabel('上传候选图').setInputFiles(await makeImage(`镜${i + 1}.png`, colors[i]));
    await page.getByRole('radio', { name: `镜${i + 1}.png`, exact: true }).check();
    if (i === 0) {
      await page.getByLabel('上传候选图').setInputFiles(await makeImage('替换.png', '#154f44'));
      await page.getByRole('radio', { name: '替换.png' }).check();
    }
  }
  const viewport = page.locator('.react-flow__viewport');
  const zoom = () => viewport.evaluate(el => new DOMMatrix(getComputedStyle(el).transform).a);
  const initialZoom = await zoom();
  await page.getByRole('button', { name: '缩小画布' }).click();
  await expect.poll(zoom).toBeLessThan(initialZoom);
  await page.getByRole('button', { name: '适应画布' }).click();
  const node = page.getByTestId('镜头卡-4');
  await expect(node).toBeVisible();
  const frame = node.locator('..');
  const transform = () => frame.evaluate(el => el.style.transform);
  const before = await transform();
  const b = (await node.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + 15);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + 75, { steps: 12 });
  await page.mouse.up();
  await expect.poll(transform).not.toBe(before);
  const after = await transform();
  await expect(page.getByRole('status')).toHaveText('已保存');
  await page.reload();
  await page.getByRole('button', { name: '无限画布', exact: true }).click();
  await expect(node).toBeVisible();
  await expect.poll(transform).toBe(after);
  const open = (n: number) => page.getByRole('button', { name: `编辑镜头 ${n}`, exact: true }).click();
  await open(1);
  await expect(reference).toBeChecked();
  await expect(page.getByRole('radio', { name: '替换.png' })).toBeChecked();
  await expect(page.getByRole('radio', { name: '镜1.png' })).not.toBeChecked();
  await open(2);
  await expect(reference).toBeChecked();
  await expect(page.getByRole('radio', { name: '镜2.png' })).toBeChecked();
  await page.getByRole('button', { name: '适应画布' }).click();
  await page.screenshot({ path: info.outputPath('canvas.png') });
  await open(4);
  const exportButton = page.getByRole('button', { name: '导出分镜' });
  await page.getByLabel('镜号', { exact: true }).fill('2');
  await exportButton.click();
  await expect(page.getByRole('alert')).toContainText('重复');
  await page.getByLabel('镜号', { exact: true }).fill('4');
  const download = page.waitForEvent('download');
  await exportButton.click();
  const path = info.outputPath('storyboard.zip');
  await (await download).saveAs(path);
  const zip = await JSZip.loadAsync(await readFile(path));
  const csv = await zip.file('storyboard.csv')!.async('string');
  expect(csv.trim().split(/\r?\n/)).toEqual([
    '镜头编号,解说台词,图片文件名',
    ...dialogues.map((line, i) => `${i + 1},${line},00${i + 1}.png`),
  ]);
  expect(Object.keys(zip.files).filter(name => !zip.files[name].dir).sort()).toEqual([
    'images/001.png', 'images/002.png', 'images/003.png', 'images/004.png', 'storyboard.csv',
  ]);
  expect(Buffer.from(await zip.file('images/001.png')!.async('uint8array'))).toEqual((await makeImage('替换.png', '#154f44')).buffer);
});
