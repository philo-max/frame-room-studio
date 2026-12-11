#!/usr/bin/env python3
"""
格间 · 本地 ComfyUI 批量渲染脚本（RTX 5060 8GB 显存友好版）

通过 ComfyUI HTTP API (默认 http://127.0.0.1:8188) 按 storyboard.json 批量排队生成：
- mode=image : 批量生成静态分镜底图
- mode=i2v   : 将已有分镜底图送入 Wan 2.2 工作流生成动态视频片段（自动依据 duration 换算 4k+1 帧数）

特性：
- 断点续跑：默认跳过已存在的输出文件（加 --force 覆盖重跑）
- 8GB 显存保护：启动前检测本地 TTS 端口并提示错峰；每镜完成后调用 /free 清理显存碎片
- --dry-run：无需启动 ComfyUI 即可校验工作流模板与节点注入结果
"""

from __future__ import annotations

import argparse
import copy
import json
import os
import socket
import sys
import time
import urllib.parse
from pathlib import Path
from typing import Any

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

ROOT_DIR = Path(__file__).resolve().parent.parent


def is_port_open(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(0.4)
        return sock.connect_ex((host, port)) == 0


def calc_wan_frame_count(duration_sec: float, fps: int = 16, max_frames: int = 65) -> int:
    """Wan 2.2 要求帧数满足 4k + 1，并为 8GB 显存设置安全上限。"""
    raw = max(17, int(round(duration_sec * fps)))
    aligned = ((raw - 1 + 2) // 4) * 4 + 1
    return min(max_frames, max(17, aligned))


def load_workflow(path: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    meta = raw.pop("_meta", {})
    return raw, meta


def inject_workflow(
    template: dict[str, Any],
    meta: dict[str, Any],
    shot: dict[str, Any],
    mode: str,
    uploaded_image_name: str | None = None,
) -> dict[str, Any]:
    wf = copy.deepcopy(template)
    node_map = meta.get("node_map", {})
    shot_id = str(shot["id"])
    prompt = str(shot.get("video_prompt" if mode == "i2v" else "image_prompt", "")).strip()
    if not prompt:
        prompt = str(shot.get("prompt", "")).strip()
    negative = str(shot.get("negative_prompt", "")).strip()

    pos_id = node_map.get("positive_prompt")
    if pos_id and pos_id in wf:
        wf[pos_id]["inputs"]["text"] = prompt

    neg_id = node_map.get("negative_prompt")
    if neg_id and neg_id in wf and negative:
        wf[neg_id]["inputs"]["text"] = negative

    sampler_id = node_map.get("sampler")
    if sampler_id and sampler_id in wf:
        seed = shot.get("seed")
        if seed is not None:
            wf[sampler_id]["inputs"]["seed"] = int(seed)

    if mode == "image":
        save_id = node_map.get("save_image")
        if save_id and save_id in wf:
            wf[save_id]["inputs"]["filename_prefix"] = f"frameroom_{shot_id}"
    else:
        load_id = node_map.get("load_image")
        if load_id and load_id in wf and uploaded_image_name:
            wf[load_id]["inputs"]["image"] = uploaded_image_name

        cond_id = node_map.get("i2v_conditioning")
        if cond_id and cond_id in wf:
            fps = int(meta.get("fps", 16))
            max_frames = int(meta.get("max_frames_8gb", 65))
            duration = float(shot.get("duration", 3.0))
            wf[cond_id]["inputs"]["length"] = calc_wan_frame_count(duration, fps=fps, max_frames=max_frames)

        save_id = node_map.get("save_video")
        if save_id and save_id in wf:
            wf[save_id]["inputs"]["filename_prefix"] = f"frameroom_{shot_id}_i2v"

    return wf


def upload_image(base_url: str, image_path: Path) -> str:
    import requests

    with image_path.open("rb") as f:
        resp = requests.post(
            f"{base_url}/upload/image",
            files={"image": (image_path.name, f, "application/octet-stream")},
            data={"overwrite": "true"},
            timeout=60,
        )
    resp.raise_for_status()
    return str(resp.json()["name"])


def queue_and_wait(base_url: str, workflow: dict[str, Any], poll_sec: float = 2.0) -> dict[str, Any]:
    import requests

    resp = requests.post(f"{base_url}/prompt", json={"prompt": workflow}, timeout=30)
    resp.raise_for_status()
    prompt_id = resp.json()["prompt_id"]
    print(f"    -> 已入队 prompt_id={prompt_id}，等待 ComfyUI 渲染...")

    while True:
        hist = requests.get(f"{base_url}/history/{prompt_id}", timeout=30)
        hist.raise_for_status()
        payload = hist.json()
        if prompt_id in payload:
            return payload[prompt_id]
        time.sleep(poll_sec)


def download_first_output(base_url: str, history_item: dict[str, Any], dest_dir: Path, stem: str) -> Path:
    import requests

    outputs = history_item.get("outputs", {})
    for node_output in outputs.values():
        for bucket in ("gifs", "videos", "images"):
            items = node_output.get(bucket) or []
            if not items:
                continue
            item = items[0]
            filename = item["filename"]
            params = urllib.parse.urlencode(
                {
                    "filename": filename,
                    "subfolder": item.get("subfolder", ""),
                    "type": item.get("type", "output"),
                }
            )
            resp = requests.get(f"{base_url}/view?{params}", timeout=120)
            resp.raise_for_status()
            ext = Path(filename).suffix or (".mp4" if bucket != "images" else ".png")
            out_path = dest_dir / f"{stem}{ext}"
            out_path.write_bytes(resp.content)
            return out_path
    raise RuntimeError("ComfyUI 已完成执行，但未在 history outputs 中发现图片或视频文件。")


def free_vram(base_url: str) -> None:
    import requests

    try:
        requests.post(
            f"{base_url}/free",
            json={"unload_models": False, "free_memory": True},
            timeout=10,
        )
    except Exception:
        pass


def main() -> int:
    parser = argparse.ArgumentParser(description="调用本地 ComfyUI 批量生成分镜底图与图生视频")
    parser.add_argument("storyboard", type=Path, help="storyboard.json 路径")
    parser.add_argument("--mode", choices=["image", "i2v"], default="image", help="image=底图，i2v=图生视频")
    parser.add_argument("--workflow", type=Path, help="自定义 API 格式工作流 JSON 路径")
    parser.add_argument("--shots", nargs="*", help="仅运行指定镜头 ID（如 shot_01 shot_03）")
    parser.add_argument("--force", action="store_true", help="强制覆盖已有产物")
    parser.add_argument("--dry-run", action="store_true", help="仅校验工作流注入参数，不连接 ComfyUI")
    args = parser.parse_args()

    storyboard_path = args.storyboard.resolve()
    episode_dir = storyboard_path.parent
    data = json.loads(storyboard_path.read_text(encoding="utf-8"))
    shots = data.get("shots", [])

    default_wf = (
        ROOT_DIR / "workflows" / ("i2v_wan22_5060_8gb.api.json" if args.mode == "i2v" else "t2i_keyframe_lowvram.api.json")
    )
    workflow_path = (args.workflow or default_wf).resolve()
    template, meta = load_workflow(workflow_path)
    base_url = os.getenv("COMFYUI_URL", "http://127.0.0.1:8188").rstrip("/")

    # 8GB VRAM guard: warn if local TTS service appears active
    for tts_name, tts_port in (("IndexTTS 2", 9880), ("CosyVoice", 50000)):
        if is_port_open("127.0.0.1", tts_port):
            print(
                f"[VRAM 警告] 检测到本地 {tts_name} (端口 {tts_port}) 仍在运行！"
                "RTX 5060 仅 8GB 显存，请先停止本地 TTS 释放显存后再跑 ComfyUI。"
            )

    if not args.dry_run:
        parsed = urllib.parse.urlparse(base_url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        if not is_port_open(host, port):
            print(f"[错误] 无法连接到本地 ComfyUI：{base_url}")
            print("请先按 docs/local-deploy-rtx5060.md 启动 ComfyUI（带 --lowvram 参数），或先用 --dry-run 校验。")
            return 1

    out_dir = episode_dir / ("videos" if args.mode == "i2v" else "images")
    out_dir.mkdir(parents=True, exist_ok=True)

    target_ids = set(args.shots) if args.shots else None
    for shot in shots:
        shot_id = str(shot["id"])
        if target_ids and shot_id not in target_ids:
            continue
        if args.mode == "i2v" and shot.get("motion_backend", "kenburns") != "comfyui":
            print(f"  - [{shot_id}] motion_backend={shot.get('motion_backend', 'kenburns')}，跳过 ComfyUI I2V")
            continue

        field_key = "video_path" if args.mode == "i2v" else "image_path"
        existing = shot.get(field_key)
        if existing and not args.force:
            existing_file = (episode_dir / existing).resolve()
            if existing_file.exists() and existing_file.stat().st_size > 1000:
                print(f"  - [{shot_id}] 已存在 {existing}，断点跳过")
                continue

        uploaded_name = None
        if args.mode == "i2v":
            img_rel = shot.get("image_path")
            if not img_rel:
                raise RuntimeError(f"[{shot_id}] 缺少 image_path，无法执行图生视频。")
            img_file = (episode_dir / img_rel).resolve()
            if not img_file.exists():
                raise RuntimeError(f"[{shot_id}] 首帧图片不存在：{img_file}")
            uploaded_name = img_file.name if args.dry_run else upload_image(base_url, img_file)

        wf = inject_workflow(template, meta, shot, args.mode, uploaded_name)
        if args.dry_run:
            extra = ""
            if args.mode == "i2v":
                cond_id = meta.get("node_map", {}).get("i2v_conditioning")
                if cond_id and cond_id in wf:
                    extra = f", frames={wf[cond_id]['inputs']['length']} @ {meta.get('fps', 16)}fps"
            print(f"  - [DRY-RUN] [{shot_id}] mode={args.mode}, workflow={workflow_path.name}{extra}")
            continue

        print(f"  - [{shot_id}] 提交到 ComfyUI ({args.mode})...")
        history = queue_and_wait(base_url, wf)
        saved = download_first_output(base_url, history, out_dir, shot_id)
        shot[field_key] = saved.relative_to(episode_dir).as_posix()
        free_vram(base_url)
        print(f"    -> 已保存：{shot[field_key]}")
        storyboard_path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    print("[ComfyUI] 任务流程结束。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
