# ComfyUI 工作流说明（RTX 5060 8GB 显存专版）

本目录存放 ComfyUI **API 格式**工作流模板，供 `scripts/comfy_runner.py` 批量调用：

- `t2i_keyframe_lowvram.api.json`：分镜底图生成（默认 1280×720 16:9，8GB 显存安全）。
- `i2v_wan22_5060_8gb.api.json`：Wan 2.2 图生视频模板，采用 **480P（832×480 @ 16fps）生成 → 2x 超分 → 1920×1080 输出** 的低显存策略。

### 8GB 显存防爆要点
1. 启动 ComfyUI 时务必带 `--lowvram --reserve-vram 0.8` 参数。
2. 严禁与本地 IndexTTS 2 / CosyVoice 同时占用显存；始终按「先配音并停 TTS → 再启 ComfyUI 生图/生视频」的顺序错峰执行。
3. 如在 ComfyUI 网页端微调节点，请打开开发者模式后选择 **Save (API Format)** 覆盖对应 JSON，并同步检查 `_meta.node_map` 中的节点 ID。
