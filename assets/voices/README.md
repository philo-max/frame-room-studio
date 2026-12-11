# 角色参考干声库（`assets/voices/`）

将每个角色的 **5~10 秒干净无背景音干声** 按 `<speaker>.wav` 命名放在本目录（例如 `linxi.wav`）。

运行 `scripts/tts_runner.py --backend indextts` 或 `--backend cosyvoice` 时，脚本会按 `storyboard.json` 中的 `speaker` 自动匹配对应干声进行音色克隆。
