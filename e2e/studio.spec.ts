import { expect, test } from '@playwright/test';
import { createStudioProject } from './studio-fixtures';

function wav() {
  const rate = 8000, samples = rate * 2;
  const buffer = Buffer.alloc(44 + samples * 2);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVEfmt ', 8);
  buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28);
  buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34); buffer.write('data', 36);
  buffer.writeUInt32LE(samples * 2, 40);
  for (let n = 0; n < samples; n++) buffer.writeInt16LE(Math.round(Math.sin(n * 2 * Math.PI * 440 / rate) * 800), 44 + n * 2);
  return buffer;
}

test('保留同地址的旧画布工程并迁移到项目首页', async ({ page }) => {
  await page.route('/', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>migration fixture</title>' }));
  await page.goto('/');
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('manga-canvas', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('projects', 'readwrite');
      tx.objectStore('projects').put({
        version: 1,
        shots: [{
          id: 'legacy-shot-1',
          number: 1,
          framing: '远景',
          action: '开门',
          dialogue: '旧画布第一镜台词。',
          prompt: '',
          referenceIds: [],
          candidateIds: [],
          selectedId: null,
          position: { x: 40, y: 40 },
        }],
        assets: {},
        referenceAssetIds: [],
      }, 'active');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }));
  await page.unroute('/');
  await page.reload();
  const migrated = page.getByRole('link', { name: /已迁移的分镜项目/ });
  await expect(migrated).toHaveCount(1);
  await expect(migrated).toContainText('1 集 · 0 / 1 镜已选图');
  const projectLink = await migrated.getAttribute('href');
  await page.reload();
  await expect(migrated).toHaveAttribute('href', projectLink!);
  await migrated.click();
  await page.getByRole('button', { name: '编辑镜头 1', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '台词', exact: true })).toHaveValue('旧画布第一镜台词。');
  const legacyPreserved = await page.evaluate(() => new Promise<string | null>((resolve, reject) => {
    const request = indexedDB.open('manga-canvas', 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('projects', 'readonly');
      const getReq = tx.objectStore('projects').get('active');
      getReq.onsuccess = () => { db.close(); resolve(getReq.result?.shots?.[0]?.dialogue ?? null); };
      getReq.onerror = () => { db.close(); reject(getReq.error); };
    };
  }));
  expect(legacyPreserved).toBe('旧画布第一镜台词。');
});

test('同源双标签并发编辑阻止静默覆盖并支持重载同步', async ({ context }) => {
  const tabA = await context.newPage();
  const tabB = await context.newPage();
  await tabA.goto('/');
  await tabB.goto('/');
  await expect(tabA.getByRole('status')).toHaveText('已保存');
  await expect(tabB.getByRole('status')).toHaveText('已保存');

  await createStudioProject(tabA, '标签A项目');
  await expect(tabA.getByRole('status')).toHaveText('已保存');

  await createStudioProject(tabB, '标签B项目');
  await expect(tabB.getByRole('alert')).toContainText('检测到其他标签页已保存更新');
  await expect(tabB.getByRole('status')).toHaveText('保存冲突');

  await tabB.getByRole('button', { name: '重新载入最新数据' }).click();
  await expect(tabB.getByRole('link', { name: /标签A项目/ })).toBeVisible();
  await expect(tabB.getByRole('link', { name: /标签B项目/ })).toHaveCount(0);
});

test('项目和剧集隔离，外部声音可试听并跨刷新恢复', async ({ page }, info) => {
  await page.goto('/');
  await createStudioProject(page, '晨光来信');
  await page.getByRole('button', { name: '添加镜头' }).click();
  await page.getByRole('textbox', { name: '台词', exact: true }).fill('她听见风吹过走廊。');
  const still = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 640; canvas.height = 360;
    const ctx = canvas.getContext('2d')!;
    const gradient = ctx.createLinearGradient(0, 0, 640, 360);
    gradient.addColorStop(0, '#231b28'); gradient.addColorStop(1, '#b0553c');
    ctx.fillStyle = gradient; ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = '#171519';
    for (const x of [0, 125, 512, 611]) ctx.fillRect(x, 0, 25, 360);
    ctx.beginPath(); ctx.moveTo(0, 360); ctx.lineTo(335, 268); ctx.lineTo(640, 360); ctx.fill();
    ctx.fillStyle = '#e8b573'; ctx.fillRect(307, 112, 102, 171);
    ctx.fillStyle = '#342025'; ctx.fillRect(355, 112, 5, 171); ctx.fillRect(307, 180, 102, 5);
    ctx.fillStyle = '#2e2025'; ctx.beginPath(); ctx.arc(334, 213, 15, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(318, 228); ctx.lineTo(350, 228); ctx.lineTo(365, 309); ctx.lineTo(306, 309); ctx.fill();
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  await page.getByLabel('上传候选图').setInputFiles({ name: '走廊分镜.png', mimeType: 'image/png', buffer: Buffer.from(still, 'base64') });
  await page.getByRole('radio', { name: '走廊分镜.png' }).check();
  await page.getByLabel('上传外部配音').setInputFiles({ name: '旁白.wav', mimeType: 'audio/wav', buffer: wav() });
  const player = page.locator('audio');
  await expect(player).toBeVisible();
  await expect.poll(() => player.evaluate((node: HTMLAudioElement) => node.duration)).toBe(2);
  await player.evaluate((node: HTMLAudioElement) => node.play());
  await expect.poll(() => player.evaluate((node: HTMLAudioElement) => node.currentTime)).toBeGreaterThan(0);
  await page.getByLabel('上传外部配音').setInputFiles({ name: '损坏.wav', mimeType: 'audio/wav', buffer: Buffer.from('broken') });
  await expect(page.getByRole('region', { name: '外部配音' }).getByRole('alert')).not.toBeEmpty();
  await expect(page.getByText('旁白.wav', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '新建剧集' }).click();
  await page.getByLabel('剧集名称').fill('雨夜');
  await page.getByRole('button', { name: '保存剧集' }).click();
  await expect(page.getByRole('link', { name: /雨夜/ })).toHaveAttribute('aria-current', 'page');
  await expect(player).toHaveCount(0);
  await page.getByRole('button', { name: '添加镜头' }).click();
  await page.getByRole('textbox', { name: '台词', exact: true }).fill('雨落在窗外。');
  await page.getByRole('link', { name: '返回项目首页' }).click();
  await createStudioProject(page, '海边来客');
  await expect(page.getByRole('button', { name: '编辑镜头 1', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: '返回项目首页' }).click();
  await expect(page.getByRole('link', { name: /晨光来信/ })).toContainText('2 集 · 1 / 2 镜已选图');
  await page.screenshot({ path: info.outputPath('studio-home.png') });
  await page.getByRole('link', { name: /晨光来信/ }).click();
  await page.getByRole('button', { name: '编辑镜头 1', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '台词', exact: true })).toHaveValue('她听见风吹过走廊。');
  await expect(page.getByText('旁白.wav', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '无限画布', exact: true }).click();
  await expect(page.getByTestId('镜头卡-1')).toBeVisible();
  await page.getByRole('button', { name: '分镜列表', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('已保存');
  await page.reload();
  await page.getByRole('button', { name: '编辑镜头 1', exact: true }).click();
  await expect.poll(() => player.evaluate((node: HTMLAudioElement) => node.duration)).toBe(2);
  await page.screenshot({ path: info.outputPath('studio-episode.png') });
  await page.getByRole('link', { name: /雨夜/ }).click();
  await page.getByRole('button', { name: '编辑镜头 1', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '台词', exact: true })).toHaveValue('雨落在窗外。');
  await expect(player).toHaveCount(0);
});
