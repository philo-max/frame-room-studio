# RTX 5060 笔记本（8GB VRAM / CUDA 12.8+）本地部署清单

本清单专为 **RTX 5060 Laptop（Blackwell `sm_120` / 8GB 显存）** 设计，所有大型运行环境和权重统一隔离在 **`F:\AI-Runtime`**（不污染系统 Python，也不混入 Git 代码仓库）。

> [!IMPORTANT]
> **8GB 显存铁律：本地配音（IndexTTS 2）与本地生图/生视频（ComfyUI）务必错峰运行！**
> 正确节奏：先启动 IndexTTS 2 跑完 `tts_runner.py` → 彻底关闭 IndexTTS 2 释放显存 → 再启动带 `--lowvram` 的 ComfyUI 跑 `comfy_runner.py`。

---

## 一、创建独立运行目录（PowerShell）

```powershell
New-Item -ItemType Directory -Force -Path "F:\AI-Runtime" | Out-Null
Set-Location "F:\AI-Runtime"
```

---

## 二、部署 ComfyUI（适配 RTX 5060 + CUDA 12.8+）

```powershell
# 1. 拉取 ComfyUI 主程序
git clone https://github.com/comfyanonymous/ComfyUI.git F:\AI-Runtime\ComfyUI
Set-Location F:\AI-Runtime\ComfyUI

# 2. 使用 uv 创建 Python 3.12 独立虚拟环境（隔离系统 CPU 版 torch）
uv venv .venv --python 3.12
.\.venv\Scripts\Activate.ps1

# 3. 安装支持 RTX 5060 (sm_120) 的 PyTorch CUDA 12.8 版本
uv pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128

# 4. 验证 GPU 是否识别成功（应输出 True 与 NVIDIA GeForce RTX 5060 Laptop GPU）
python -c "import torch; print(torch.__version__, torch.cuda.is_available(), torch.cuda.get_device_name(0))"

# 5. 安装 ComfyUI 依赖
uv pip install -r requirements.txt

# 6. 安装 8GB 显存必备插件：GGUF 量化加载器 + 视频输出节点
git clone https://github.com/city96/ComfyUI-GGUF.git custom_nodes\ComfyUI-GGUF
uv pip install -r custom_nodes\ComfyUI-GGUF\requirements.txt

git clone https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite.git custom_nodes\ComfyUI-VideoHelperSuite
uv pip install -r custom_nodes\ComfyUI-VideoHelperSuite\requirements.txt
```

### 推荐下载的模型权重（确认后再下载，合计约 14–22 GB）

| 用途 | 推荐权重（8GB 显存首选） | 放置目录（`F:\AI-Runtime\ComfyUI\models\`） | 预计体积 |
|---|---|---|---|
| **图生视频主模型（首选）** | Wan 2.2 TI2V 5B `Q4_K_M.gguf`（或 Wan 2.2 I2V 14B `Q4_K_S.gguf`，14B 需较大系统内存 offload） | `diffusion_models/` | ~3.6 GB (5B) / ~9.5 GB (14B) |
| **文本编码器** | `umt5_xxl_fp8_e4m3fn_scaled.safetensors` | `text_encoders/` | ~6.7 GB |
| **视频 VAE** | `wan_2.1_vae.safetensors` | `vae/` | ~254 MB |
| **480P → 1080P 超分** | `RealESRGAN_x2plus.pth` | `upscale_models/` | ~67 MB |
| **日系漫剧底图（可选）** | `animagineXL_v40.safetensors` 或 `waiNSFWIllustrious` / Flux Dev GGUF Q4 | `checkpoints/` 或 `diffusion_models/` | ~6.5 GB |

### 启动 ComfyUI（RTX 5060 8GB 防爆显存命令）

```powershell
Set-Location F:\AI-Runtime\ComfyUI
.\.venv\Scripts\python.exe main.py --listen 127.0.0.1 --port 8188 --lowvram --reserve-vram 0.8 --preview-method none
```

启动后验证：`http://127.0.0.1:8188` 可打开，同时 Antigravity 中的 `comfyui` MCP 也会自动连上该端口。

---

## 三、部署本地零样本克隆配音（IndexTTS 2）

```powershell
# 1. 拉取 IndexTTS 2
git clone https://github.com/index-tts/index-tts.git F:\AI-Runtime\index-tts
Set-Location F:\AI-Runtime\index-tts

# 2. 创建独立虚拟环境（与 ComfyUI 互不干扰）
uv venv .venv --python 3.12
.\.venv\Scripts\Activate.ps1
uv pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu128
uv pip install -e .

# 3. 下载模型权重（建议使用 HuggingFace 镜像或 ModelScope，约 4–6 GB）
# $env:HF_ENDPOINT = "https://hf-mirror.com"
# huggingface-cli download IndexTeam/IndexTTS-2 --local-dir checkpoints
```

启动本地 HTTP API（监听 `127.0.0.1:9880`，跑完配音后按 `Ctrl+C` 关闭再启动 ComfyUI）：

```powershell
# 确认参考干声已放入项目 assets/voices/linxi.wav（5~10 秒干净人声）
# 然后在项目目录运行：
python scripts/tts_runner.py episodes/ep01/storyboard.json --backend indextts
```

---

## 四、一键跑通全流程命令（示例：3 镜冒烟测试）

```powershell
# 1. 先配音并反推每镜精确时长（未部署本地模型前可先用 --backend edge 零配置验证）
python scripts/tts_runner.py episodes/ep01/storyboard.json --backend edge

# 2. （可选）启动 ComfyUI 后跑本地图生视频（先用 --dry-run 校验节点）
python scripts/comfy_runner.py episodes/ep01/storyboard.json --mode i2v --dry-run

# 3. （可选）配好 GEMINI_API_KEY 后跑 Veo 3.1 高光镜头（先用 --dry-run 校验）
python scripts/veo_runner.py episodes/ep01/storyboard.json --dry-run

# 4. FFmpeg 自动运镜 + 配音 + 字幕拼接导出 1080p preview.mp4
python scripts/assemble.py episodes/ep01/storyboard.json
```
