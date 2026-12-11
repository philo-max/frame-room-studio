#!/usr/bin/env python3
"""
格间 · Google Gemini Veo 3.1 高光视频镜头生成脚本

通过环境变量 GEMINI_API_KEY 调用 Gemini API 的 Veo 3.1 Fast / Lite 模型：
- 支持传入本地首帧图片（image_path）与可选尾帧图片（last_frame_path）
- 自动发起 predictLongRunning 异步任务、轮询 Operation 状态并下载 MP4
- 支持断点续跑与 --dry-run 载荷预检
"""

from __future__ import annotations

import argparse
import base64
import json
import mimetypes
import os
import sys
import time
from pathlib import Path
from typing import Any
from urllib import error, request

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

API_BASE = "https://generativelanguage.googleapis.com/v1beta"


def encode_image(path: Path) -> dict[str, str]:
    mime, _ = mimetypes.guess_type(path.name)
    if mime not in ("image/png", "image/jpeg", "image/webp"):
        mime = "image/jpeg" if path.suffix.lower() in (".jpg", ".jpeg") else "image/png"
    b64 = base64.b64encode(path.read_bytes()).decode("ascii")
    return {"bytesBase64Encoded": b64, "mimeType": mime}


def api_json(url: str, api_key: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = request.Request(
        url,
        data=data,
        headers={
            "x-goog-api-key": api_key,
            "Content-Type": "application/json",
        },
        method="POST" if payload is not None else "GET",
    )
    try:
        with request.urlopen(req, timeout=120) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"Gemini Veo API 请求失败 (HTTP {exc.code}): {detail}") from exc


def download_video(uri: str, api_key: str, out_path: Path) -> None:
    req = request.Request(uri, headers={"x-goog-api-key": api_key}, method="GET")
    with request.urlopen(req, timeout=240) as resp:
        out_path.write_bytes(resp.read())


def build_request_body(shot: dict[str, Any], episode_dir: Path, aspect_ratio: str) -> dict[str, Any]:
    prompt = str(shot.get("video_prompt") or shot.get("image_prompt") or shot.get("prompt") or "").strip()
    if not prompt:
        raise RuntimeError(f"[{shot['id']}] 缺少 video_prompt / prompt，无法提交 Veo。")

    instance: dict[str, Any] = {"prompt": prompt}
    first_frame = shot.get("image_path")
    if first_frame:
        p = (episode_dir / first_frame).resolve()
        if not p.exists():
            raise RuntimeError(f"[{shot['id']}] 首帧图片不存在：{p}")
        instance["image"] = encode_image(p)

    last_frame = shot.get("last_frame_path")
    if last_frame:
        p = (episode_dir / last_frame).resolve()
        if not p.exists():
            raise RuntimeError(f"[{shot['id']}] 尾帧图片不存在：{p}")
        instance["lastFrame"] = encode_image(p)

    # Veo 3.1 supports 4, 6, 8 second durations
    raw_dur = float(shot.get("duration", 4.0))
    veo_dur = 4 if raw_dur <= 5.0 else (6 if raw_dur <= 7.0 else 8)

    return {
        "instances": [instance],
        "parameters": {
            "aspectRatio": aspect_ratio,
            "durationSeconds": veo_dur,
            "sampleCount": 1,
        },
    }


def extract_video_uri(operation: dict[str, Any]) -> str:
    response = operation.get("response", {})
    samples = (
        response.get("generateVideoResponse", {}).get("generatedSamples")
        or response.get("generatedVideos")
        or []
    )
    for sample in samples:
        video = sample.get("video", sample)
        uri = video.get("uri") or video.get("downloadUri")
        if uri:
            return str(uri)
    raise RuntimeError(f"Veo 任务完成但未返回视频下载地址：{json.dumps(operation, ensure_ascii=False)[:600]}")


def main() -> int:
    parser = argparse.ArgumentParser(description="调用 Google Gemini Veo 3.1 生成高光视频镜头")
    parser.add_argument("storyboard", type=Path, help="storyboard.json 路径")
    parser.add_argument(
        "--model",
        default=os.getenv("VEO_MODEL", "veo-3.1-fast-generate-preview"),
        help="Veo 模型名（默认 veo-3.1-fast-generate-preview，可切 veo-3.1-lite-generate-preview）",
    )
    parser.add_argument("--shots", nargs="*", help="仅生成指定镜头 ID（默认仅处理 motion_backend=veo 的镜头）")
    parser.add_argument("--poll", type=float, default=10.0, help="轮询间隔秒数（默认 10s）")
    parser.add_argument("--force", action="store_true", help="强制覆盖已有视频")
    parser.add_argument("--dry-run", action="store_true", help="仅检查首尾帧与参数载荷，不消耗 API 额度")
    args = parser.parse_args()

    storyboard_path = args.storyboard.resolve()
    episode_dir = storyboard_path.parent
    data = json.loads(storyboard_path.read_text(encoding="utf-8"))
    aspect_ratio = str(data.get("aspect_ratio", "16:9"))
    shots = data.get("shots", [])

    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key and not args.dry_run:
        print("[错误] 未检测到环境变量 GEMINI_API_KEY。请在 .env 中配置后再执行，或先使用 --dry-run 校验。")
        return 1

    videos_dir = episode_dir / "videos"
    videos_dir.mkdir(parents=True, exist_ok=True)
    target_ids = set(args.shots) if args.shots else None

    for shot in shots:
        shot_id = str(shot["id"])
        if target_ids:
            if shot_id not in target_ids:
                continue
        elif shot.get("motion_backend") != "veo":
            continue

        existing = shot.get("video_path")
        if existing and not args.force:
            existing_file = (episode_dir / existing).resolve()
            if existing_file.exists() and existing_file.stat().st_size > 10_000:
                print(f"  - [{shot_id}] 已存在视频 {existing}，断点跳过")
                continue

        payload = build_request_body(shot, episode_dir, aspect_ratio)
        if args.dry_run:
            inst = payload["instances"][0]
            print(
                f"  - [DRY-RUN] [{shot_id}] model={args.model}, "
                f"duration={payload['parameters']['durationSeconds']}s, "
                f"first_frame={'image' in inst}, last_frame={'lastFrame' in inst}"
            )
            continue

        print(f"  - [{shot_id}] 提交 Veo 任务 ({args.model})...")
        op = api_json(f"{API_BASE}/models/{args.model}:predictLongRunning", api_key, payload)
        op_name = op.get("name")
        if not op_name:
            raise RuntimeError(f"Veo 未返回 operation name：{op}")
        print(f"    -> operation={op_name}，开始轮询...")

        while not op.get("done"):
            time.sleep(args.poll)
            op = api_json(f"{API_BASE}/{op_name}", api_key)
            if op.get("error"):
                raise RuntimeError(f"Veo 任务失败：{op['error']}")

        uri = extract_video_uri(op)
        out_mp4 = videos_dir / f"{shot_id}_veo.mp4"
        download_video(uri, api_key, out_mp4)
        shot["video_path"] = out_mp4.relative_to(episode_dir).as_posix()
        print(f"    -> 下载完成：{shot['video_path']} ({out_mp4.stat().st_size} bytes)")
        storyboard_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print("[Veo] 任务流程结束。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
