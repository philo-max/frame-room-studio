import asyncio
import json
import subprocess
from pathlib import Path

import edge_tts

VOICE = "zh-CN-XiaoxiaoNeural"
BASE_DIR = Path(__file__).resolve().parent.parent
AUDIO_DIR = BASE_DIR / "audio"

SHOTS = [
    {
        "shot": 1,
        "text": "凌晨十二点四十分，末班地铁，只剩我一个人。",
        "rate": "-8%",
        "pitch": "-3Hz",
        "cues": [
            (0.0, 0.45, "凌晨十二点四十分，"),
            (0.45, 1.0, "末班地铁，只剩我一个人。"),
        ],
    },
    {
        "shot": 2,
        "text": "直到手机震了一下。发件人空白，只有一句话：别抬头，看车窗里，你身后。",
        "rate": "-6%",
        "pitch": "-4Hz",
        "cues": [
            (0.0, 0.50, "直到手机震了一下——发件人空白，只有一句话："),
            (0.50, 1.0, "「别抬头，看车窗里，你身后。」"),
        ],
    },
    {
        "shot": 3,
        "text": "我屏住呼吸抬眼看玻璃。我身后的空位上，坐着一个和我穿着同款风衣的人。",
        "rate": "-9%",
        "pitch": "-4Hz",
        "cues": [
            (0.0, 0.42, "我屏住呼吸抬眼看玻璃——"),
            (0.42, 1.0, "我身后的空位上，坐着一个和我穿着同款风衣的人。"),
        ],
    },
    {
        "shot": 4,
        "text": "可我猛地回头，整节车厢空空荡荡，什么都没有。",
        "rate": "+2%",
        "pitch": "-2Hz",
        "cues": [
            (0.0, 0.38, "可我猛地回头——"),
            (0.38, 1.0, "整节车厢空空荡荡，什么都没有。"),
        ],
    },
    {
        "shot": 5,
        "text": "当我再转回窗边，倒影里的那个我，已经抬起头，冲我笑了。",
        "rate": "-12%",
        "pitch": "-5Hz",
        "cues": [
            (0.0, 0.36, "当我再转回窗边，"),
            (0.36, 1.0, "倒影里的那个「我」，已经抬起头，冲我笑了。"),
        ],
    },
    {
        "shot": 6,
        "text": "下一秒，手机又亮了。下一站，换我下车了。",
        "rate": "-14%",
        "pitch": "-6Hz",
        "cues": [
            (0.0, 0.48, "下一秒，手机又亮了："),
            (0.48, 1.0, "「下一站，换我下车了。」"),
        ],
    },
]


def probe_duration(path: Path) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(path),
        ],
        text=True,
    ).strip()
    return float(out)


async def main() -> None:
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    metadata = []

    for item in SHOTS:
        num = item["shot"]
        mp3_path = AUDIO_DIR / f"shot-{num:02d}.mp3"
        comm = edge_tts.Communicate(
            item["text"],
            VOICE,
            rate=item["rate"],
            pitch=item["pitch"],
        )
        boundaries = []
        with mp3_path.open("wb") as f:
            async for chunk in comm.stream():
                if chunk["type"] == "audio":
                    f.write(chunk["data"])
                elif chunk["type"] in ("WordBoundary", "SentenceBoundary"):
                    boundaries.append(
                        {
                            "type": chunk["type"],
                            "offset": round(chunk["offset"] / 1e7, 3),
                            "duration": round(chunk["duration"] / 1e7, 3),
                            "text": chunk["text"],
                        }
                    )

        duration = probe_duration(mp3_path)
        metadata.append(
            {
                "shot": num,
                "file": mp3_path.name,
                "voice": VOICE,
                "duration": round(duration, 3),
                "text": item["text"],
                "cues": item["cues"],
                "boundaries": boundaries,
            }
        )
        print(
            f"Shot {num:02d}: {duration:.2f}s | {mp3_path.stat().st_size} bytes | {len(boundaries)} boundaries"
        )

    timings_path = AUDIO_DIR / "timings.json"
    timings_path.write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"Saved timings to {timings_path}")


if __name__ == "__main__":
    asyncio.run(main())
