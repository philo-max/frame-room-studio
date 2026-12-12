# 格间 · Frame Room Studio（AI 漫剧制作台与自动化制片工作流）

本地单人 AI 漫剧创作与自动化制片工作台，包含两部分：

1. **「格间」桌面客户端（React + Electron `.exe`）**：项目档案首页、多剧集隔离管理、16:9 分镜成图监视器、角色/场景参考图复用、候选图版本对比选定、原生 MP3/WAV 配音试听与坏音频预检，以及可一键切换的**无限画布**自由排镜视图。
2. **自动化制片脚本与 RTX 5060 8GB 部署方案（`scripts/` + `workflows/`）**：遵循「先配音、再反推视频时长」原则，串联本地 ComfyUI（Wan 2.2 480P → 1080P 低显存工作流）、本地 IndexTTS 2 / CosyVoice（或云端 MiniMax / Edge TTS）、Google Gemini Veo 3.1 高光视频与 FFmpeg 自动推拉运镜/字幕成片拼接。

---

## 快速开始

### 1. 直接使用 Windows 桌面版（无需安装 Node.js）

前往本仓库的 **GitHub Releases** 页面下载最新单文件便携版 `FrameRoom-Studio-0.2.1-win-x64-portable.exe`（`v0.2.1`），双击即可运行。
- **内置「制片管线」可视化面板（v0.2.0 新增）**：在剧集顶部点击「制片管线」，可实时检测本机 Python / FFmpeg / ComfyUI (`:8188`) / IndexTTS (`:9880`) / Gemini Key 状态，直接在界面内点击 **「一键配音并出片」** 自动完成批量配音、回填单镜试听播放器与 FFmpeg 1080p 成片导出，并实时滚动查看运行日志。
- 桌面版采用固定本地协议 `app://frame-room/`，项目、图片与配音 Blob 持久保存在 `%APPDATA%\manga-canvas`，移动 `.exe` 或重启不会丢失数据。

### 2. 从源码启动或重新打包 `.exe`

环境要求：Node.js 24+、Python 3.12+、FFmpeg（已加入 PATH）。

```powershell
# 安装前端与 Electron 依赖
npm ci

# 方式 A：启动网页开发版（http://127.0.0.1:5174）
npm run dev

# 方式 B：直接拉起桌面窗口
npm run desktop

# 方式 C：重新打包 Windows 便携版 .exe（产物输出到 release/）
npm run dist:win
```

---

## 自动化制片流水线（`scripts/`）

先安装轻量 Python 依赖并按需准备 `.env`（复制 `.env.example` 为 `.env`，切勿提交真实密钥）：

```powershell
uv pip install -r scripts/requirements.txt
Copy-Item .env.example .env
```

按以下 4 步跑通 3 镜头冒烟样例（[episodes/ep01/storyboard.json](episodes/ep01/storyboard.json)）：

```powershell
# 1. 先配音并自动回写每镜精确时长（支持 edge / indextts / cosyvoice / minimax）
python scripts/tts_runner.py episodes/ep01/storyboard.json --backend edge

# 2. 批量驱动本地 ComfyUI 生成底图或 Wan 2.2 图生视频（先 --dry-run 预检，正式跑请先停本地 TTS 释放 8GB 显存）
python scripts/comfy_runner.py episodes/ep01/storyboard.json --mode i2v --dry-run

# 3. （可选）调用 Google Gemini Veo 3.1 Fast / Lite 生成高光动态镜头（需配置 GEMINI_API_KEY）
python scripts/veo_runner.py episodes/ep01/storyboard.json --dry-run

# 4. FFmpeg 自动添加 Ken Burns 推拉/平移运镜 + 配音 + 字幕，导出 1080p 成片
python scripts/assemble.py episodes/ep01/storyboard.json
```

成片默认输出至 `episodes/ep01/output/preview.mp4`。

---

## RTX 5060（8GB 显存）本地模型部署与 MCP 接入

- **本地 ComfyUI（Wan 2.2 GGUF Q4 + 480P 超分 1080P）+ IndexTTS 2 完整部署命令**：见 [docs/local-deploy-rtx5060.md](docs/local-deploy-rtx5060.md)。
- **Agent MCP 插件接入模板**：参考 [mcp_config.example.json](mcp_config.example.json)，可合并进 `~/.gemini/config/mcp_config.json` 以接入 `comfyui-mcp` 与 `minimax-mcp-js`（无任何硬编码 Key）。

---

## 目录结构

```text
.
├── src/                  # 「格间」前端源码（React + TypeScript + React Flow + IndexedDB）
├── electron/             # Electron 桌面壳主进程与自定义协议（app://frame-room/）
├── build/                # Windows 应用图标资源
├── scripts/              # 自动化制片脚本（tts_runner / comfy_runner / veo_runner / assemble）
├── workflows/            # RTX 5060 8GB 低显存 ComfyUI API 工作流模板
├── assets/               # 角色定妆参考图（characters/）与角色参考干声说明（voices/）
├── episodes/             # 分镜样例（ep01 3 镜冒烟样例 + ep01-last-train 6 镜完整示例）
├── docs/                 # 设计文档与 RTX 5060 本地部署指南
├── mcp_config.example.json
└── .env.example
```

---

## 验证与测试

```powershell
npm run lint
npm run build
npm test
npm run test:e2e
```

## 许可协议

本项目采用 [MIT License](LICENSE) 开源。仓库不包含任何 API Key、私有配置或模型权重文件。
