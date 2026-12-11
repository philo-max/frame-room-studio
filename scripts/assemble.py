#!/usr/bin/env python3
"""
格间 · FFmpeg 自动成片拼接脚本

读取 episodes/<ep>/storyboard.json，自动完成：
1. 静态分镜图自动添加缓慢推拉/平移（Ken Burns）运镜；动态视频片段自动统一帧率、画幅与时长。
2. 对齐每镜 WAV/MP3 配音轨道（无配音镜头自动补静音）。
3. 自动生成 ASS 影院字幕并烧录到画面底部。
4. 可选混入 BGM 背景音乐，最终拼接导出 preview.mp4（1920x1080 / 30fps / H.264 + AAC）。
"""

from __future__ import annotations

import argparse
import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

WIDTH = 1920
HEIGHT = 1080
FPS = 30


def format_ass_time(seconds: float) -> str:
    cs = max(0, int(round(seconds * 100)))
    h = cs // 360000
    m = (cs % 360000) // 6000
    s = (cs % 6000) // 100
    c = cs % 100
    return f"{h}:{m:02d}:{s:02d}.{c:02d}"


def escape_ass_text(text: str) -> str:
    return text.replace("\\", r"\\").replace("{", r"\{").replace("}", r"\}").replace("\n", r"\N")


def escape_ffmpeg_filter_path(path: Path) -> str:
    # FFmpeg subtitles filter on Windows requires forward slashes and escaped drive colon
    return path.resolve().as_posix().replace(":", r"\:").replace("'", r"\'")


def build_ken_burns_filter(camera: str, frames: int) -> str:
    # Upscale first so zoompan moves smoothly without pixel jitter
    n = max(1, frames - 1)
    if camera == "zoom_out":
        z = f"max(1.0,1.10-0.10*on/{n})"
        x = "iw/2-(iw/zoom/2)"
        y = "ih/2-(ih/zoom/2)"
    elif camera == "pan_right":
        z = "1.08"
        x = f"(iw-iw/zoom)*(0.25+0.50*on/{n})"
        y = "ih/2-(ih/zoom/2)"
    elif camera == "pan_left":
        z = "1.08"
        x = f"(iw-iw/zoom)*(0.75-0.50*on/{n})"
        y = "ih/2-(ih/zoom/2)"
    else:  # zoom_in (default)
        z = f"min(1.10,1.0+0.10*on/{n})"
        x = "iw/2-(iw/zoom/2)"
        y = "ih/2-(ih/zoom/2)"

    return (
        f"scale={WIDTH * 2}:{HEIGHT * 2}:force_original_aspect_ratio=increase,"
        f"crop={WIDTH * 2}:{HEIGHT * 2},"
        f"zoompan=z='{z}':x='{x}':y='{y}':d={frames}:s={WIDTH}x{HEIGHT}:fps={FPS},"
        "format=yuv420p"
    )


def render_shot_clip(shot: dict[str, Any], episode_dir: Path, out_clip: Path, lead_in: float) -> float:
    duration = max(1.0, float(shot.get("duration", 3.5)))
    frames = max(FPS, int(math.ceil(duration * FPS)))
    actual_dur = frames / FPS

    video_rel = shot.get("video_path")
    image_rel = shot.get("image_path")
    audio_rel = shot.get("audio_path")

    video_file = (episode_dir / video_rel).resolve() if video_rel else None
    image_file = (episode_dir / image_rel).resolve() if image_rel else None
    audio_file = (episode_dir / audio_rel).resolve() if audio_rel else None

    cmd = ["ffmpeg", "-y", "-v", "error"]
    if video_file and video_file.exists():
        cmd += ["-stream_loop", "-1", "-i", str(video_file)]
        vfilter = (
            f"scale={WIDTH}:{HEIGHT}:force_original_aspect_ratio=increase,"
            f"crop={WIDTH}:{HEIGHT},fps={FPS},trim=duration={actual_dur:.3f},setpts=PTS-STARTPTS,format=yuv420p"
        )
    elif image_file and image_file.exists():
        cmd += ["-loop", "1", "-i", str(image_file)]
        vfilter = build_ken_burns_filter(str(shot.get("camera", "zoom_in")), frames)
    else:
        raise RuntimeError(f"[{shot['id']}] 既无有效 video_path 也无有效 image_path，无法拼接。")

    if audio_file and audio_file.exists():
        cmd += ["-i", str(audio_file)]
        delay_ms = int(round(lead_in * 1000))
        afilter = (
            f"[1:a]aresample=48000,aformat=channel_layouts=stereo,"
            f"adelay={delay_ms}|{delay_ms},apad=whole_dur={actual_dur:.3f},"
            f"atrim=0:{actual_dur:.3f}[aout]"
        )
    else:
        cmd += ["-f", "lavfi", "-t", f"{actual_dur:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
        afilter = f"[1:a]atrim=0:{actual_dur:.3f}[aout]"

    cmd += [
        "-filter_complex",
        f"[0:v]{vfilter}[vout];{afilter}",
        "-map",
        "[vout]",
        "-map",
        "[aout]",
        "-t",
        f"{actual_dur:.3f}",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        str(out_clip),
    ]
    subprocess.run(cmd, check=True)
    return actual_dur


def write_ass_subtitles(entries: list[tuple[float, float, str]], out_ass: Path) -> None:
    header = """[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 1080
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Noto Sans SC,44,&H00ECF3F6,&H000000FF,&H18100C0A,&H70000000,0,0,0,0,100,100,1,0,1,2.2,1.5,2,90,90,54,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    lines = [header]
    for start, end, text in entries:
        clean = escape_ass_text(text.strip())
        if clean:
            lines.append(
                f"Dialogue: 0,{format_ass_time(start)},{format_ass_time(end)},Default,,0,0,0,,{clean}\n"
            )
    out_ass.write_text("".join(lines), encoding="utf-8")


def assemble_episode(storyboard_path: Path, output_path: Path | None) -> Path:
    episode_dir = storyboard_path.parent
    data = json.loads(storyboard_path.read_text(encoding="utf-8"))
    shots = data.get("shots", [])
    if not shots:
        raise RuntimeError(f"{storyboard_path} 中未找到任何镜头。")

    out_video = output_path.resolve() if output_path else (episode_dir / "output" / "preview.mp4")
    out_video.parent.mkdir(parents=True, exist_ok=True)
    bgm_rel = data.get("bgm_path")
    bgm_file = (episode_dir / bgm_rel).resolve() if bgm_rel else None
    if bgm_file and not bgm_file.exists():
        bgm_file = None

    lead_in = 0.25
    with tempfile.TemporaryDirectory(prefix="frameroom_assemble_") as tmp_name:
        tmp_dir = Path(tmp_name)
        clip_paths: list[Path] = []
        sub_entries: list[tuple[float, float, str]] = []
        cursor = 0.0

        print(f"[Assemble] 正在渲染 {len(shots)} 个镜头片段...")
        for idx, shot in enumerate(shots, start=1):
            clip = tmp_dir / f"clip_{idx:03d}.mp4"
            dur = render_shot_clip(shot, episode_dir, clip, lead_in=lead_in)
            clip_paths.append(clip)

            dialogue = str(shot.get("dialogue", "")).strip()
            if dialogue:
                sub_start = cursor + lead_in
                audio_dur = float(shot.get("audio_duration", max(1.0, dur - lead_in * 2)))
                sub_end = min(cursor + dur - 0.08, sub_start + audio_dur + 0.15)
                sub_entries.append((sub_start, sub_end, dialogue))
            print(f"  - [{shot['id']}] {dur:.2f}s ({'video' if shot.get('video_path') else 'kenburns'})")
            cursor += dur

        concat_list = tmp_dir / "concat.txt"
        concat_list.write_text(
            "".join(f"file '{p.resolve().as_posix()}'\n" for p in clip_paths),
            encoding="utf-8",
        )
        merged_mp4 = tmp_dir / "merged.mp4"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_list),
                "-c",
                "copy",
                str(merged_mp4),
            ],
            check=True,
        )

        ass_path = tmp_dir / "subtitles.ass"
        write_ass_subtitles(sub_entries, ass_path)
        escaped_ass = escape_ffmpeg_filter_path(ass_path)

        final_cmd = ["ffmpeg", "-y", "-v", "error", "-i", str(merged_mp4)]
        if bgm_file:
            final_cmd += ["-stream_loop", "-1", "-i", str(bgm_file)]
            final_cmd += [
                "-filter_complex",
                f"[0:v]subtitles='{escaped_ass}'[vout];"
                f"[1:a]volume=0.18,atrim=0:{cursor:.3f}[bgm];"
                "[0:a][bgm]amix=inputs=2:duration=first:dropout_transition=2[aout]",
                "-map",
                "[vout]",
                "-map",
                "[aout]",
            ]
        else:
            final_cmd += [
                "-vf",
                f"subtitles='{escaped_ass}'",
                "-map",
                "0:v",
                "-map",
                "0:a",
            ]

        final_cmd += [
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            str(out_video),
        ]
        subprocess.run(final_cmd, check=True)

    print(f"[Assemble] 成片导出成功：{out_video} ({out_video.stat().st_size} bytes, {cursor:.2f}s)")
    return out_video


def main() -> int:
    parser = argparse.ArgumentParser(description="使用 FFmpeg 拼接分镜素材、配音、BGM 与字幕导出 preview.mp4")
    parser.add_argument("storyboard", type=Path, help="storyboard.json 路径")
    parser.add_argument("-o", "--output", type=Path, help="输出 MP4 路径（默认 episodes/<ep>/output/preview.mp4）")
    args = parser.parse_args()

    assemble_episode(args.storyboard.resolve(), args.output)
    return 0


if __name__ == "__main__":
    sys.exit(main())
