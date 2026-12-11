#!/usr/bin/env python3
"""
格间 · 批量配音脚本（先配音、再反推视频时长）

读取 episodes/<ep>/storyboard.json，按每个镜头的 dialogue 生成标准 WAV 音轨，
使用 ffprobe 精确读取时长后自动回写到 storyboard.json 的 duration 与 audio_path 字段。

支持后端（通过 --backend 切换）：
- indextts  : 本地 IndexTTS 2 HTTP API（支持参考干声克隆，免费、需与 ComfyUI 错峰运行）
- cosyvoice : 本地 CosyVoice HTTP API（支持 zero-shot 音色克隆）
- minimax   : 云端 MiniMax T2A v2 API（需配置 MINIMAX_API_KEY）
- edge      : 零配置微软神经网络语音（无需本地模型或 API Key，适合快速冒烟测试）
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any
from urllib import request

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

ROOT_DIR = Path(__file__).resolve().parent.parent


def probe_duration(media_path: Path) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(media_path),
        ],
        text=True,
    ).strip()
    return round(float(out), 3)


def convert_to_standard_wav(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(src),
            "-ac",
            "1",
            "-ar",
            "48000",
            "-c:a",
            "pcm_s16le",
            str(dst),
        ],
        check=True,
    )


def resolve_ref_audio(shot: dict[str, Any], episode_dir: Path) -> Path | None:
    ref = shot.get("voice_ref")
    if ref:
        candidate = (episode_dir / ref).resolve() if not Path(ref).is_absolute() else Path(ref)
        if candidate.exists():
            return candidate
        root_candidate = (ROOT_DIR / ref).resolve()
        if root_candidate.exists():
            return root_candidate
    speaker = shot.get("speaker")
    if speaker:
        for ext in (".wav", ".mp3", ".flac"):
            p = ROOT_DIR / "assets" / "voices" / f"{speaker}{ext}"
            if p.exists():
                return p
    return None


def synth_indextts(text: str, out_wav: Path, ref_audio: Path | None, shot: dict[str, Any]) -> None:
    try:
        import requests
    except ImportError as exc:
        raise RuntimeError("请先安装 requests：pip install requests") from exc

    base_url = os.getenv("INDEXTTS_URL", "http://127.0.0.1:9880").rstrip("/")
    endpoint = os.getenv("INDEXTTS_ENDPOINT", f"{base_url}/tts")
    payload: dict[str, Any] = {
        "text": text,
        "emo_alpha": shot.get("emo_alpha", 0.65),
    }

    if ref_audio is not None:
        with ref_audio.open("rb") as f:
            resp = requests.post(
                endpoint,
                data=payload,
                files={"spk_audio_prompt": (ref_audio.name, f, "audio/wav")},
                timeout=180,
            )
    else:
        resp = requests.post(endpoint, json=payload, timeout=180)

    resp.raise_for_status()
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp.write(resp.content)
        tmp_path = Path(tmp.name)
    try:
        convert_to_standard_wav(tmp_path, out_wav)
    finally:
        tmp_path.unlink(missing_ok=True)


def synth_cosyvoice(text: str, out_wav: Path, ref_audio: Path | None, shot: dict[str, Any]) -> None:
    try:
        import requests
    except ImportError as exc:
        raise RuntimeError("请先安装 requests：pip install requests") from exc

    base_url = os.getenv("COSYVOICE_URL", "http://127.0.0.1:50000").rstrip("/")
    if ref_audio is None:
        raise RuntimeError(
            "CosyVoice zero-shot 模式需要角色 5~10 秒参考干声，请放到 assets/voices/<speaker>.wav 或在镜头中填写 voice_ref。"
        )
    prompt_text = shot.get("voice_ref_text", "")
    with ref_audio.open("rb") as f:
        resp = requests.post(
            f"{base_url}/inference_zero_shot",
            data={"tts_text": text, "prompt_text": prompt_text},
            files={"prompt_wav": (ref_audio.name, f, "audio/wav")},
            timeout=180,
        )
    resp.raise_for_status()
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        tmp.write(resp.content)
        tmp_path = Path(tmp.name)
    try:
        convert_to_standard_wav(tmp_path, out_wav)
    finally:
        tmp_path.unlink(missing_ok=True)


def synth_minimax(text: str, out_wav: Path, shot: dict[str, Any]) -> None:
    api_key = os.getenv("MINIMAX_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("未配置 MINIMAX_API_KEY，请在 .env 中填写或改用 --backend indextts / edge。")
    api_host = os.getenv("MINIMAX_API_HOST", "https://api.minimaxi.com").rstrip("/")
    voice_id = shot.get("minimax_voice_id") or os.getenv("MINIMAX_VOICE_ID", "female-shaonv")
    body = json.dumps(
        {
            "model": shot.get("minimax_model", "speech-02-hd"),
            "text": text,
            "stream": False,
            "voice_setting": {
                "voice_id": voice_id,
                "speed": float(shot.get("speed", 1.0)),
                "vol": 1.0,
                "pitch": int(shot.get("pitch_shift", 0)),
            },
            "audio_setting": {
                "sample_rate": 32000,
                "bitrate": 128000,
                "format": "mp3",
                "channel": 1,
            },
        }
    ).encode("utf-8")

    req = request.Request(
        f"{api_host}/v1/t2a_v2",
        data=body,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )
    with request.urlopen(req, timeout=120) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    audio_hex = data.get("data", {}).get("audio")
    if not audio_hex:
        raise RuntimeError(f"MiniMax 返回异常：{data.get('base_resp', data)}")

    with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tmp:
        tmp.write(bytes.fromhex(audio_hex))
        tmp_path = Path(tmp.name)
    try:
        convert_to_standard_wav(tmp_path, out_wav)
    finally:
        tmp_path.unlink(missing_ok=True)


def synth_edge(text: str, out_wav: Path, shot: dict[str, Any]) -> None:
    try:
        import edge_tts
    except ImportError as exc:
        raise RuntimeError("请先安装 edge-tts：pip install edge-tts") from exc

    voice = shot.get("edge_voice", "zh-CN-XiaoxiaoNeural")
    rate = shot.get("edge_rate", "-6%")
    pitch = shot.get("edge_pitch", "-2Hz")

    async def _run(tmp_mp3: Path) -> None:
        comm = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch)
        await comm.save(str(tmp_mp3))

    with tempfile.NamedTemporaryFile(suffix=".mp3", delete=False) as tmp:
        tmp_mp3 = Path(tmp.name)
    try:
        asyncio.run(_run(tmp_mp3))
        convert_to_standard_wav(tmp_mp3, out_wav)
    finally:
        tmp_mp3.unlink(missing_ok=True)


def process_storyboard(
    storyboard_path: Path,
    backend: str,
    padding_sec: float,
    force: bool,
) -> None:
    episode_dir = storyboard_path.parent
    data = json.loads(storyboard_path.read_text(encoding="utf-8"))
    shots = data.get("shots", [])
    if not shots:
        raise RuntimeError(f"{storyboard_path} 中未找到 shots 列表。")

    audio_dir = episode_dir / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)

    print(f"[TTS] 加载分镜：{storyboard_path}（共 {len(shots)} 镜，后端={backend}）")
    if backend in ("indextts", "cosyvoice"):
        print("[VRAM 提醒] 使用本地 TTS 期间请确保已暂停 ComfyUI，完成后再释放显存启动 ComfyUI。")

    for shot in shots:
        shot_id = str(shot["id"])
        dialogue = str(shot.get("dialogue", "")).strip()
        if not dialogue:
            print(f"  - [{shot_id}] 无台词，保留现有 duration={shot.get('duration', 3.0)}s")
            continue

        out_wav = audio_dir / f"{shot_id}.wav"
        rel_audio = out_wav.relative_to(episode_dir).as_posix()

        if out_wav.exists() and out_wav.stat().st_size > 1000 and not force:
            print(f"  - [{shot_id}] 已存在音轨 {rel_audio}，断点跳过（如需重生成加 --force）")
        else:
            ref_audio = resolve_ref_audio(shot, episode_dir)
            print(f"  - [{shot_id}] 正在合成：{dialogue[:26]}...")
            if backend == "indextts":
                synth_indextts(dialogue, out_wav, ref_audio, shot)
            elif backend == "cosyvoice":
                synth_cosyvoice(dialogue, out_wav, ref_audio, shot)
            elif backend == "minimax":
                synth_minimax(dialogue, out_wav, shot)
            elif backend == "edge":
                synth_edge(dialogue, out_wav, shot)
            else:
                raise ValueError(f"不支持的后端：{backend}")

        audio_dur = probe_duration(out_wav)
        shot["audio_path"] = rel_audio
        shot["audio_duration"] = audio_dur
        shot["duration"] = round(audio_dur + padding_sec, 3)
        print(f"    -> audio={audio_dur:.2f}s，回写镜头时长 duration={shot['duration']:.2f}s")

    storyboard_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"[TTS] 完成，已将精确时长回写至 {storyboard_path}")


def main() -> int:
    parser = argparse.ArgumentParser(description="批量生成漫剧台词配音并回写分镜时长")
    parser.add_argument("storyboard", type=Path, help="storyboard.json 路径，例如 episodes/ep01/storyboard.json")
    parser.add_argument(
        "--backend",
        choices=["indextts", "cosyvoice", "minimax", "edge"],
        default="edge",
        help="TTS 后端（默认 edge；本地部署好后可切换 indextts / cosyvoice，云端可用 minimax）",
    )
    parser.add_argument("--padding", type=float, default=0.75, help="每镜配音前后的呼吸留白秒数（默认 0.75s）")
    parser.add_argument("--force", action="store_true", help="忽略已有音频文件强制重新生成")
    args = parser.parse_args()

    process_storyboard(args.storyboard.resolve(), args.backend, args.padding, args.force)
    return 0


if __name__ == "__main__":
    sys.exit(main())
