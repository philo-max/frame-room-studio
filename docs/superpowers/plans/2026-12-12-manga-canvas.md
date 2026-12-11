# AI 漫剧无限画布 Implementation Plan

> **For agentic workers:** Use the `subagent-driven-development` or `executing-plans` skill to implement this plan task-by-task. Steps use checkboxes. No git commit or push unless explicitly requested.

**Goal:** 在 Windows 浏览器完成四镜头画布的编辑、保存、选图与导出，并在独立渲染副本中验证真实 MP4。

**Architecture:** 画布工程独立。纯数据层管理镜头和素材 ID，IndexedDB 保存工程快照，React Flow 负责平移缩放及卡片拖动，ZIP 模块只向渲染端交接选中的图片和 CSV。未通过导出检查时保留画布数据，不写半成品。

**Tech Stack:** Node.js 22.12+、npm、Vite、React、TypeScript、`@xyflow/react`、`idb`、`jszip`、Vitest、Playwright。

---

## 已确认的渲染契约

依据 [渲染 CLI](https://github.com/philo-max/youtube-shorts-pipeline/blob/master/bin/pipeline.js)、[分镜示例](https://github.com/philo-max/youtube-shorts-pipeline/blob/master/test-data/storyboard.csv)、[Remotion 入口](https://github.com/philo-max/youtube-shorts-pipeline/blob/master/src/Root.tsx) 和 [默认主题](https://github.com/philo-max/youtube-shorts-pipeline/blob/master/theme.json) 的静态阅读：

- 从渲染仓库根目录启动 `node bin/pipeline.js`，通过 `--csv`、`--images`、`--output` 显式指定路径；不覆盖原有 `test-data`。`--check-only` 跳过配音/渲染，但仍会写入该副本的 `public/temp`，所以不在日常工程副本执行验收。
- 使用 `csv-parser`，表头 `镜头编号,解说台词,图片文件名`；保留 CSV 行序，图片名相对 `--images` 目录。渲染端会跳过空台词行，画布导出时必须阻止这类输入并指出镜号。无声镜头留到下游支持显式静默时长再做。
- 默认 `1920×1080 / 30 fps`，首版沿用；不把仓库名里的 Shorts 当作竖屏承诺。CLI 支持 `--local-tts`，但本地朗读目前经由 shell 调用，首轮验收仅使用自己编写的固定样片台词；任意用户台词接入前，渲染端应另行改为使用不经过 shell 的输入传递方式。音频缓存以镜号命名，重复验收须避开旧缓存。
- 现有仓库也有 Electron 客户端；本次交接仍走独立 CLI，不更改其桌面端、测试素材或远程仓库。以上未做运行验证。

## 文件职责

| 文件 | 职责 |
|---|---|
| `package.json`、`package-lock.json`、`vite.config.ts`、`index.html` | 前端入口、依赖锁定和本地固定地址 |
| `src/model.ts`、`src/model.test.ts` | 工程模型、镜头状态与素材引用 |
| `src/projectDb.ts`、`src/projectDb.test.ts` | 原子保存 Blob 和工程数据、恢复与版本检查 |
| `src/exportStoryboard.ts`、`src/exportStoryboard.test.ts` | 验证选定图、编码 CSV、生成 ZIP |
| `src/App.tsx`、`src/ShotCard.tsx`、`src/style.css` | 编辑工作台、画布、保存及导出反馈 |
| `playwright.config.ts`、`e2e/canvas.spec.ts` | Windows 本地浏览器四镜头闭环 |
| `README.md` | 启动、持久化边界、导出和渲染复测 |

## 1. 建立最小前端工程

- [ ] 在临时空目录运行 `npm create vite@latest manga-canvas-scaffold -- --template react-ts`，把脚手架文件合入当前工作区；保留已有 `docs/`，移除默认演示组件及图标。先确认 `node --version`，使用满足当前 Vite 要求的 Node 版本。
- [ ] 安装 `npm install @xyflow/react idb jszip`；开发依赖 `npm install -D vitest fake-indexeddb csv-parser @playwright/test`。`package.json` 增加 `test: "vitest run src"` 和 `test:e2e: "playwright test"`。`npm run build` 应完成 TypeScript 检查及打包。
- [ ] 开发服务器和 E2E 都固定用 `127.0.0.1:5174`（`npm run dev -- --host 127.0.0.1 --port 5174 --strictPort`）；浏览器存储按 origin 隔离，不混用 `localhost` 和其他端口。

## 2. 先做模型和共享引用

- [ ] 创建 `src/model.test.ts`：验证两个镜头共享单个素材 ID；两张候选图中改选第二张以后，候选列表仍保留第一张，另一镜的引用与选择不变。测试新增镜头默认编号为当前有效最大镜号加一、位置错开；拖动只改位置。先跑 `npm test -- src/model.test.ts`，预期因模块缺失失败。
- [ ] 在 `src/model.ts` 定义契约：

```ts
export type ImageMime = 'image/png' | 'image/jpeg';
export type Asset = { id: string; name: string; mime: ImageMime; blob: Blob };
export type Shot = {
  id: string; number: number; framing: string; action: string; dialogue: string;
  prompt: string; referenceIds: string[]; candidateIds: string[];
  selectedId: string | null; position: { x: number; y: number };
};
export type Project = {
  version: 1; shots: Shot[]; assets: Record<string, Asset>;
  referenceAssetIds: string[];
};
export const emptyProject: Project = {
  version: 1, shots: [], assets: {}, referenceAssetIds: [],
};
```

- [ ] 写 `addShot(project: Project): Project` 与 `updateShot(project: Project, id: string, patch: Partial<Omit<Shot, 'id'>>): Project`。用 `crypto.randomUUID()` 建稳定 ID；首张卡 `{x:40,y:40}`，后续按四列、水平间隔 320、垂直间隔 340 初始排列。用 `map` 按 ID 更新，不原地改对象。上传参考图加入 `assets` 和 `referenceAssetIds`；上传候选图加入 `assets` 与当前镜头 `candidateIds`；镜头引用只保存 ID。同一参考图上传一次后从参考库勾选复用，不复制 Blob。
- [ ] 运行 `npm test`，模型测试应通过。

## 3. 保存和恢复

- [ ] 在 `src/projectDb.test.ts` 用 `fake-indexeddb` 的独立数据库测试：首次打开得到空工程；保存四镜后重新打开能读到坐标、引用、候选与选图；未来版本返回错误，不回写空值。Blob 本身在实际浏览器 E2E 测。
- [ ] 在 `src/projectDb.ts` 用 `openDB('manga-canvas', 1, { upgrade(db) { db.createObjectStore('projects'); } })`；快照键固定 `active`。`loadProject(): Promise<Project>` 读取 `projects/active`，不存在返回 `emptyProject`，存在但 `version !== 1` 报错。`saveProject(project: Project): Promise<void>` 用单个 `put` 写完整快照。两者共享一次打开 Promise；测试实例使用独立库名避免数据串扰。
- [ ] 保存只在初始化读取成功之后启用。按需保存采用单条串行写队列，上一笔完成或失败后才处理下一笔，始终把最新未写快照留在内存。错误时页面显示「保存失败」并可用当前快照重试；初始化失败则显示读取失败，不生成空白快照覆盖原工程。运行 `npm test`，恢复与版本用例通过。

## 4. 实现可验证的 ZIP 导出

- [ ] 在 `src/exportStoryboard.test.ts` 用真实 `csv-parser` 读取 ZIP 解出的 CSV，断言 4、2、1、3 的输入行按 1、2、3、4 输出；`甲说："走吧"，随后\n门开了` 往返解析相等；验证选中图字节一致且参考图、未选中图不在 ZIP。分开测试空工程、重复镜号、空台词、候选缺失、空 Blob、损坏图片都报具体原因。图片解码用可注入的解码函数做单测，真实 PNG/JPEG 由浏览器测试。
- [ ] 在 `src/exportStoryboard.ts` 新增以下边界；验证完成后才创建 ZIP：

```ts
import JSZip from 'jszip';
import type { Project } from './model';

const quote = (s: string) => `"${s.replaceAll('"', '""')}"`;

export async function buildStoryboardZip(
  project: Project,
  decode: (blob: Blob) => Promise<void> = async (blob) => {
    const bitmap = await createImageBitmap(blob);
    bitmap.close();
  },
): Promise<Blob> {
  if (!project.shots.length) throw new Error('请先添加镜头');
  const seen = new Set<number>();
  const rows: { number: number; dialogue: string; name: string; blob: Blob }[] = [];
  for (const shot of project.shots) {
    const n = shot.number;
    if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`镜头 ${n}：镜号须为正整数`);
    if (seen.has(n)) throw new Error(`镜头 ${n}：镜号重复`);
    seen.add(n);
    const dialogue = shot.dialogue.trim();
    if (!dialogue) throw new Error(`镜头 ${n}：请填写台词`);
    const id = shot.selectedId;
    const asset = id && shot.candidateIds.includes(id) ? project.assets[id] : undefined;
    if (!asset?.blob.size) throw new Error(`镜头 ${n}：请选定有效成图`);
    const mime = asset.mime;
    if ((mime !== 'image/png' && mime !== 'image/jpeg') || asset.blob.type !== mime) {
      throw new Error(`镜头 ${n}：成图须为 PNG 或 JPEG`);
    }
    try { await decode(asset.blob); } catch { throw new Error(`镜头 ${n}：成图读取失败`); }
    rows.push({ number: n, dialogue, name: `${String(n).padStart(3, '0')}.${mime === 'image/png' ? 'png' : 'jpg'}`, blob: asset.blob });
  }
  rows.sort((a, b) => a.number - b.number);
  const zip = new JSZip();
  const csv = ['镜头编号,解说台词,图片文件名', ...rows.map(({ number, dialogue, name }) => `${number},${quote(dialogue)},${quote(name)}`)].join('\r\n') + '\r\n';
  zip.file('storyboard.csv', csv);
  for (const row of rows) zip.file(`images/${row.name}`, await row.blob.arrayBuffer());
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}
```

- [ ] ZIP 测试用 `JSZip.loadAsync(await result.arrayBuffer())` 解包；用 `Readable.from([Buffer.from(csv)])` 喂给 `csv-parser`。运行 `npm test`，确保通过。导出成功后用 `<a download="storyboard.zip">` 触发下载，延后释放 URL；失败只报错，不触发下载。

## 5. 连接画布和编辑界面

- [ ] 在 `src/App.tsx` 放顶部栏（添加镜头、保存状态、导出）、参考图库和画布。使用受控 React Flow，`<ReactFlow nodes={nodes} nodeTypes={nodeTypes} ...><Background /><Controls /></ReactFlow>`，根容器至少占满视口。用 `useNodesState` 接拖动中的位置，`onNodeDragStop` 提交到工程；避免每次移动都写磁盘。画布节点 `id` 取 `Shot.id`、`type` 为 `shot`，启用平移、滚轮缩放；初次载入 `fitView`。
- [ ] 在 `src/ShotCard.tsx` 显示镜号、成图预览、台词摘要和参考图数量，点击选中后在侧栏编辑镜号、景别、动作、台词、提示词。候选图用单选控件指定成图；图库用复选控件引用。导入控件显式 `accept="image/png,image/jpeg"`，导入时实际解码并检查 PNG/JPEG 文件签名，检查失败给文件名与原因、保留原状态。选图和参考引用控件有可访问名称；按钮和输入不触发拖动。缩略图的 Blob URL 在换图或卸载时释放。
- [ ] 编号输入允许用户临时清空编辑；以 `0` 代表待填写并在界面显示空字符串，导出时由校验拦截。保存状态至少包括「载入中／保存中／已保存／保存失败」；失败提供重试，挂在 `role="status"` 或 `role="alert"`。导出按钮运行中禁用并提示结果。
- [ ] 运行 `npm test`、`npm run build`；打开本地页面确认新增、缩放、拖动与保存可见。

## 6. 四镜头浏览器验收和下游复测

- [ ] 配置 Playwright 启动固定开发地址，运行 `npx playwright install chromium`。在 `e2e/canvas.spec.ts` 新建 4 镜；参考和候选 PNG 用测试页内 `canvas.toDataURL('image/png')` 生成不同颜色的 16×16 图，通过 `setInputFiles({ name, mimeType: 'image/png', buffer })` 上传。镜头 1、2 引用同一张参考图，镜头 1 上传两张候选并换选；拖动镜头 4，然后等待「已保存」并刷新，断言位置、引用、候选和选择恢复。更改镜头 4 为重复镜号，断言错误且无下载；再恢复并捕获 ZIP 下载，断言对应图片和顺序。
- [ ] `npm run test:e2e` 通过后，用画布制作一份真正可播放的四镜短样片 ZIP，手动解压到独立渲染副本根目录的 `preview-input`。样片台词采用自己编写的四条简单中文句子；复杂标点与多行保留在解析测试中，不借此验证旧版朗读链的任意文本支持。
- [ ] 从 [现有仓库](https://github.com/philo-max/youtube-shorts-pipeline) 准备干净的 Windows 验收副本；执行 `npm ci`（有 lockfile 时），否则 `npm install`。保留副本对应的提交 SHA。使用不含 Webhook 的干净环境和预先确认可用的中文 Windows SAPI 语音；每次复测使用干净的 `public/temp/audio`，旧缓存移到验收副本外，不动日常工程。

```powershell
node bin/pipeline.js --csv preview-input/storyboard.csv --images preview-input/images --output out/manga-preview.mp4 --check-only
if ($LASTEXITCODE -ne 0) { throw '素材预检失败' }
node bin/pipeline.js --csv preview-input/storyboard.csv --images preview-input/images --output out/manga-preview.mp4 --local-tts
if ($LASTEXITCODE -ne 0) { throw '视频渲染失败' }
Get-Item out/manga-preview.mp4 | Select-Object FullName, Length, LastWriteTime
```

- [ ] 确认预检显示读到 4 镜，实际生成新的非空 MP4；播放比对画面顺序、中文旁白、字幕及模板画幅。若本地语音组件或渲染环境缺失，分别记录素材预检和成片实测状态，不把通过预检写成已出片，也不默认把台词发送给外部配音服务。
- [ ] 在 `README.md` 记录固定启动地址、台词要求、ZIP 结构、渲染命令、模板画幅及「浏览器清理站点数据会删除工程，ZIP 只用于渲染」；填写最终实测的管线 SHA 和结果。交付前重跑 `npm test`、`npm run build`、`npm run test:e2e`。
