import { expect, type Page } from '@playwright/test';

export async function createStudioProject(page: Page, name: string) {
  await page.getByRole('button', { name: '新建项目' }).click();
  await page.getByLabel('项目名称').fill(name);
  await page.getByRole('button', { name: '创建项目' }).click();
  await expect(page.getByRole('link', { name: '返回项目首页' })).toBeVisible();
}