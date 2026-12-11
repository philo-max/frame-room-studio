import json
import math
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from scipy.signal import butter, sosfilt

BASE_DIR = Path(__file__).resolve().parent.parent
SHOTS_DIR = BASE_DIR / "shots"
AUDIO_DIR = BASE_DIR / "audio"
OUT_VIDEO = BASE_DIR / "ep01-last-train.mp4"

WIDTH = 1920
HEIGHT = 1080
FPS = 30
SAMPLE_RATE = 48000

FONT_MEDIUM = Path(r"C:\Windows\Fonts\Noto Sans SC Medium (TrueType).otf")
FONT_BOLD = Path(r"C:\Windows\Fonts\Noto Sans SC Bold (TrueType).otf")
FONT_FALLBACK = Path(r"C:\Windows\Fonts\msyh.ttc")


def load_font(path: Path, size: int) -> ImageFont.FreeTypeFont:
    target = path if path.exists() else FONT_FALLBACK
    return ImageFont.truetype(str(target), size)


def decode_audio_mono(path: Path, sr: int = SAMPLE_RATE) -> np.ndarray:
    raw = subprocess.check_output(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(path),
            "-ac",
            "1",
            "-ar",
            str(sr),
            "-f",
            "f32le",
            "-",
        ]
    )
    arr = np.frombuffer(raw, dtype=np.float32).copy()
    # Gentle 80Hz high-pass for vocal clarity
    sos = butter(2, 80, btype="highpass", fs=sr, output="sos")
    arr = sosfilt(sos, arr).astype(np.float32)
    peak = float(np.max(np.abs(arr))) if arr.size else 1.0
    if peak > 1e-6:
        arr = arr * (0.78 / peak)
    return arr


def smoothstep(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return t * t * (3.0 - 2.0 * t)


def ease_out_cubic(t: float) -> float:
    t = max(0.0, min(1.0, t))
    return 1.0 - (1.0 - t) ** 3


def prepare_image(path: Path) -> np.ndarray:
    data = np.fromfile(str(path), dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise RuntimeError(f"Failed to read image: {path}")
    # Upscale cleanly to slightly larger than 1080p for crisp Ken Burns headroom
    target_w = int(WIDTH * 1.2)
    target_h = int(HEIGHT * 1.2)
    h, w = img.shape[:2]
    scale = max(target_w / w, target_h / h)
    nw, nh = int(round(w * scale)), int(round(h * scale))
    resized = cv2.resize(img, (nw, nh), interpolation=cv2.INTER_LANCZOS4)
    # Center crop to exact 16:9 canvas with 1.2x headroom
    x0 = (nw - target_w) // 2
    y0 = (nh - target_h) // 2
    return resized[y0 : y0 + target_h, x0 : x0 + target_w]


def render_camera_frame(
    src_bgr: np.ndarray,
    progress: float,
    z0: float,
    z1: float,
    px0: float,
    py0: float,
    px1: float,
    py1: float,
    ease: str = "smooth",
    flash: float = 0.0,
) -> np.ndarray:
    u = ease_out_cubic(progress) if ease == "out" else smoothstep(progress)
    zoom = z0 + (z1 - z0) * u
    px = px0 + (px1 - px0) * u
    py = py0 + (py1 - py0) * u

    sh, sw = src_bgr.shape[:2]
    # Scale factor from src (1.2x) to output (1.0x) multiplied by zoom
    base_scale = WIDTH / sw
    s = base_scale * zoom

    cx_src = sw * (0.5 + px)
    cy_src = sh * (0.5 + py)
    tx = WIDTH * 0.5 - cx_src * s
    ty = HEIGHT * 0.5 - cy_src * s

    # Clamp translation so edges never show black gaps
    min_tx = WIDTH - sw * s
    min_ty = HEIGHT - sh * s
    tx = min(0.0, max(min_tx, tx))
    ty = min(0.0, max(min_ty, ty))

    M = np.array([[s, 0.0, tx], [0.0, s, ty]], dtype=np.float32)
    frame = cv2.warpAffine(
        src_bgr,
        M,
        (WIDTH, HEIGHT),
        flags=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_REFLECT_101,
    )
    if flash > 0.001:
        # Subtle screen glow lift
        lift = np.full_like(frame, (245, 240, 232), dtype=np.uint8)
        frame = cv2.addWeighted(frame, 1.0 - flash, lift, flash, 0.0)
    return frame


def make_vignette_overlay() -> np.ndarray:
    """Return RGBA float32 overlay for subtle cinema vignette + soft bottom subtitle gradient."""
    y = np.linspace(-1.0, 1.0, HEIGHT, dtype=np.float32)[:, None]
    x = np.linspace(-1.0, 1.0, WIDTH, dtype=np.float32)[None, :]
    r = np.sqrt((x * 0.85) ** 2 + (y * 0.95) ** 2)
    vig = np.clip((r - 0.72) / 0.65, 0.0, 1.0) ** 1.8 * 0.38

    # Soft bottom gradient for clean subtitle legibility
    y_norm = np.linspace(0.0, 1.0, HEIGHT, dtype=np.float32)[:, None]
    bottom = np.clip((y_norm - 0.76) / 0.24, 0.0, 1.0) ** 1.4 * 0.68
    alpha = np.clip(vig + bottom * (1.0 - vig), 0.0, 0.82)
    return alpha


def build_subtitle_layer(text: str, font: ImageFont.FreeTypeFont) -> np.ndarray:
    """Pre-render crisp anti-aliased RGBA subtitle strip for compositing."""
    canvas = Image.new("RGBA", (WIDTH, 180), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    bbox = draw.textbbox((0, 0), text, font=font, stroke_width=2)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    x = (WIDTH - tw) // 2
    y = (180 - th) // 2 - 4

    # Soft blurred shadow layer
    shadow = Image.new("RGBA", (WIDTH, 180), (0, 0, 0, 0))
    sdraw = ImageDraw.Draw(shadow)
    sdraw.text((x, y + 3), text, font=font, fill=(0, 0, 0, 210), stroke_width=4, stroke_fill=(0, 0, 0, 210))
    shadow = shadow.filter(ImageFilter.GaussianBlur(radius=4))
    canvas = Image.alpha_composite(canvas, shadow)

    draw = ImageDraw.Draw(canvas)
    draw.text(
        (x, y),
        text,
        font=font,
        fill=(246, 243, 236, 255),
        stroke_width=2,
        stroke_fill=(14, 18, 24, 235),
    )
    return np.array(canvas, dtype=np.uint8)


def composite_subtitle(frame_bgr: np.ndarray, sub_rgba: np.ndarray, opacity: float) -> np.ndarray:
    if opacity <= 0.01:
        return frame_bgr
    y0 = HEIGHT - 180
    roi = frame_bgr[y0:HEIGHT, :, :].astype(np.float32)
    alpha = (sub_rgba[:, :, 3:4].astype(np.float32) / 255.0) * opacity
    sub_bgr = sub_rgba[:, :, [2, 1, 0]].astype(np.float32)
    blended = roi * (1.0 - alpha) + sub_bgr * alpha
    out = frame_bgr.copy()
    out[y0:HEIGHT, :, :] = np.clip(blended, 0, 255).astype(np.uint8)
    return out


def make_card_frame(title: str, subtitle: str, kicker: str = "") -> np.ndarray:
    img = Image.new("RGB", (WIDTH, HEIGHT), (10, 13, 18))
    arr = np.array(img, dtype=np.float32)
    # Subtle cold cyan midnight glow in center
    y = np.linspace(-1.0, 1.0, HEIGHT, dtype=np.float32)[:, None]
    x = np.linspace(-1.0, 1.0, WIDTH, dtype=np.float32)[None, :]
    glow = np.exp(-((x * 1.1) ** 2 + (y * 1.4) ** 2) * 1.8)
    arr[:, :, 0] += glow * 10.0
    arr[:, :, 1] += glow * 26.0
    arr[:, :, 2] += glow * 34.0
    img = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")

    draw = ImageDraw.Draw(img)
    f_title = load_font(FONT_BOLD, 74)
    f_sub = load_font(FONT_MEDIUM, 28)
    f_kick = load_font(FONT_MEDIUM, 22)

    if kicker:
        kb = draw.textbbox((0, 0), kicker, font=f_kick)
        draw.text(((WIDTH - (kb[2] - kb[0])) // 2, HEIGHT // 2 - 118), kicker, font=f_kick, fill=(138, 178, 192))

    tb = draw.textbbox((0, 0), title, font=f_title)
    draw.text(((WIDTH - (tb[2] - tb[0])) // 2, HEIGHT // 2 - 64), title, font=f_title, fill=(242, 238, 228))

    # Minimal accent divider line
    line_y = HEIGHT // 2 + 44
    draw.line([(WIDTH // 2 - 120, line_y), (WIDTH // 2 + 120, line_y)], fill=(148, 44, 34), width=3)

    if subtitle:
        sb = draw.textbbox((0, 0), subtitle, font=f_sub)
        draw.text(((WIDTH - (sb[2] - sb[0])) // 2, line_y + 24), subtitle, font=f_sub, fill=(176, 182, 188))

    return cv2.cvtColor(np.array(img), cv2.COLOR_RGB2BGR)


def synthesize_soundtrack(total_sec: float, shot_windows: list[dict], voice_tracks: list[tuple[float, np.ndarray]]) -> np.ndarray:
    """Create cinema-grade stereo soundtrack: subway ambience + foley + suspense drone + neural VO."""
    n = int(math.ceil(total_sec * SAMPLE_RATE))
    rng = np.random.default_rng(20261212)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE

    # 1. Late-night subway low rumble (filtered brown/pink noise)
    white = rng.standard_normal(n).astype(np.float32)
    sos_rumble = butter(3, [35, 145], btype="bandpass", fs=SAMPLE_RATE, output="sos")
    rumble = sosfilt(sos_rumble, white).astype(np.float32)
    rumble /= max(1e-6, float(np.max(np.abs(rumble))))

    # Subtle rhythmic rail click-clack every 1.9s
    rails = np.zeros(n, dtype=np.float32)
    pos = 0.7
    while pos < total_sec - 2.0:
        for delta, amp in [(0.0, 0.55), (0.16, 0.40)]:
            idx = int((pos + delta) * SAMPLE_RATE)
            dur = int(0.065 * SAMPLE_RATE)
            if idx + dur < n:
                seg = rng.standard_normal(dur).astype(np.float32) * np.exp(-np.linspace(0, 6.5, dur, dtype=np.float32))
                rails[idx : idx + dur] += seg * amp
        pos += 1.92
    sos_rail = butter(2, [140, 420], btype="bandpass", fs=SAMPLE_RATE, output="sos")
    rails = sosfilt(sos_rail, rails).astype(np.float32)
    rails /= max(1e-6, float(np.max(np.abs(rails))))

    ambience = rumble * 0.085 + rails * 0.032

    # Drop ambience into eerie near-silence during Shot 4 ("empty car") and fade out cleanly at outro
    amb_env = np.ones(n, dtype=np.float32)
    # Gentle fade in
    fade_in = int(1.0 * SAMPLE_RATE)
    amb_env[:fade_in] = np.linspace(0.0, 1.0, fade_in, dtype=np.float32)
    # Shot 4 silence dip
    s4 = shot_windows[3]
    s4_start = int((s4["start"] + 0.55) * SAMPLE_RATE)
    s4_end = int((s4["end"] + 0.15) * SAMPLE_RATE)
    ramp = int(0.35 * SAMPLE_RATE)
    if s4_start + ramp < s4_end:
        amb_env[s4_start : s4_start + ramp] = np.linspace(1.0, 0.22, ramp, dtype=np.float32)
        amb_env[s4_start + ramp : s4_end] = 0.22
        if s4_end + ramp < n:
            amb_env[s4_end : s4_end + ramp] = np.linspace(0.22, 0.55, ramp, dtype=np.float32)
            amb_env[s4_end + ramp :] = 0.55

    # Cut ambience hard on Shot 6 end cliffhanger
    s6_end = int(shot_windows[5]["end"] * SAMPLE_RATE)
    cut_ramp = int(0.18 * SAMPLE_RATE)
    if s6_end < n:
        amb_env[max(0, s6_end - cut_ramp) : s6_end] *= np.linspace(1.0, 0.0, cut_ramp, dtype=np.float32)
        amb_env[s6_end:] = 0.0

    bed = ambience * amb_env

    # 2. Shot 2 smartphone buzz (two subtle pulses)
    s2_t = shot_windows[1]["start"] + 0.22
    for offset in (0.0, 0.22):
        i0 = int((s2_t + offset) * SAMPLE_RATE)
        dur = int(0.14 * SAMPLE_RATE)
        if i0 + dur < n:
            tt = np.arange(dur, dtype=np.float32) / SAMPLE_RATE
            env = np.sin(np.pi * tt / 0.14) ** 0.7
            buzz = (np.sin(2 * np.pi * 138 * tt) * 0.65 + np.sin(2 * np.pi * 276 * tt) * 0.25) * env * 0.14
            bed[i0 : i0 + dur] += buzz

    # 3. Suspense dark sub-drone rising from Shot 3 -> Shot 6
    s3_start = shot_windows[2]["start"]
    drone_start = int(s3_start * SAMPLE_RATE)
    drone_end = min(n, s6_end)
    if drone_end > drone_start:
        dt = np.arange(drone_end - drone_start, dtype=np.float32) / SAMPLE_RATE
        prog = dt / max(1e-3, (drone_end - drone_start) / SAMPLE_RATE)
        # Tense minor-second detuned dark drone (55Hz + 58.27Hz)
        drone = (
            np.sin(2 * np.pi * 55.0 * dt) * 0.6
            + np.sin(2 * np.pi * 58.27 * dt) * 0.35
            + np.sin(2 * np.pi * 110.0 * dt) * 0.15
        )
        drone_env = (prog ** 1.4) * 0.11 * np.clip(dt / 1.2, 0.0, 1.0)
        bed[drone_start:drone_end] += (drone * drone_env).astype(np.float32)

    # 4. Shot 6 eerie glassy notification chime ("下一秒，手机又亮了")
    s6_chime_t = shot_windows[5]["start"] + 0.35
    ci0 = int(s6_chime_t * SAMPLE_RATE)
    cdur = int(0.9 * SAMPLE_RATE)
    if ci0 + cdur < n:
        ct = np.arange(cdur, dtype=np.float32) / SAMPLE_RATE
        chime = (
            np.sin(2 * np.pi * 1318.5 * ct) * np.exp(-ct * 5.2) * 0.10
            + np.sin(2 * np.pi * 1760.0 * np.maximum(0.0, ct - 0.11)) * (ct >= 0.11) * np.exp(-np.maximum(0.0, ct - 0.11) * 4.5) * 0.08
        )
        bed[ci0 : ci0 + cdur] += chime.astype(np.float32)

    # 5. Climax sub-bass sting right at black-screen cut
    bi0 = max(0, s6_end - int(0.05 * SAMPLE_RATE))
    bdur = int(1.6 * SAMPLE_RATE)
    if bi0 + bdur <= n:
        bt = np.arange(bdur, dtype=np.float32) / SAMPLE_RATE
        freq = 72.0 * np.exp(-bt * 1.1) + 34.0
        phase = 2 * np.pi * np.cumsum(freq) / SAMPLE_RATE
        boom = np.sin(phase) * np.exp(-bt * 2.2) * np.clip(bt / 0.015, 0.0, 1.0) * 0.38
        bed[bi0 : bi0 + bdur] += boom.astype(np.float32)

    # 6. Stereo spread slightly on bed, crisp centered voiceover with light ducking
    left = bed.copy()
    right = np.roll(bed, int(0.004 * SAMPLE_RATE)) * 0.96

    voice_bus = np.zeros(n, dtype=np.float32)
    for start_t, vo in voice_tracks:
        i0 = int(round(start_t * SAMPLE_RATE))
        i1 = min(n, i0 + len(vo))
        if i1 > i0:
            voice_bus[i0:i1] += vo[: i1 - i0]

    # Gentle sidechain ducking when voice is active
    vo_energy = np.abs(voice_bus)
    win = int(0.12 * SAMPLE_RATE)
    kernel = np.ones(win, dtype=np.float32) / win
    vo_smooth = np.convolve(vo_energy, kernel, mode="same")
    duck = 1.0 - np.clip(vo_smooth * 3.0, 0.0, 0.35)

    left = left * duck + voice_bus * 0.92
    right = right * duck + voice_bus * 0.92

    stereo = np.stack([left, right], axis=1)
    # Soft limiter
    stereo = np.tanh(stereo * 0.95) * 0.95
    return stereo.astype(np.float32)


def main() -> None:
    timings = json.loads((AUDIO_DIR / "timings.json").read_text(encoding="utf-8"))

    # Per-shot camera choreography: (z0, z1, px0, py0, px1, py1, ease, lead_in, tail_pad)
    CHOREO = {
        1: (1.02, 1.10, 0.02, 0.01, -0.05, 0.02, "smooth", 0.45, 0.65),
        2: (1.02, 1.11, -0.02, 0.01, 0.02, 0.03, "smooth", 0.45, 0.60),
        3: (1.03, 1.12, -0.04, 0.00, 0.06, 0.01, "smooth", 0.35, 0.65),
        4: (1.14, 1.02, -0.04, 0.00, 0.02, 0.00, "out", 0.25, 0.70),
        5: (1.02, 1.13, -0.03, 0.00, 0.06, -0.01, "smooth", 0.40, 0.75),
        6: (1.01, 1.11, 0.00, 0.00, 0.02, -0.01, "smooth", 0.50, 1.10),
    }

    INTRO_DUR = 1.9
    OUTRO_DUR = 2.0
    XFADE = 0.35

    sub_font = load_font(FONT_MEDIUM, 44)
    vignette = make_vignette_overlay()[:, :, None]

    # Build timeline & decode voices
    timeline = []
    voice_tracks = []
    cursor = INTRO_DUR

    for item in timings:
        num = item["shot"]
        z0, z1, px0, py0, px1, py1, ease, lead_in, tail_pad = CHOREO[num]
        vo = decode_audio_mono(AUDIO_DIR / item["file"])
        vo_dur = len(vo) / SAMPLE_RATE
        shot_dur = lead_in + vo_dur + tail_pad

        # Build subtitle cue layers
        cue_layers = []
        for frac0, frac1, text in item["cues"]:
            cue_layers.append(
                {
                    "t0": lead_in + vo_dur * frac0,
                    "t1": lead_in + vo_dur * frac1 + (0.28 if frac1 >= 0.99 else 0.04),
                    "rgba": build_subtitle_layer(text, sub_font),
                }
            )

        voice_tracks.append((cursor + lead_in, vo))
        timeline.append(
            {
                "shot": num,
                "start": cursor,
                "end": cursor + shot_dur,
                "duration": shot_dur,
                "lead_in": lead_in,
                "src": prepare_image(SHOTS_DIR / f"shot-{num:02d}.jpg"),
                "choreo": (z0, z1, px0, py0, px1, py1, ease),
                "cues": cue_layers,
            }
        )
        cursor += shot_dur

    total_sec = cursor + OUTRO_DUR
    total_frames = int(math.ceil(total_sec * FPS))
    print(f"Total duration: {total_sec:.2f}s ({total_frames} frames @ {FPS} fps)")

    # Synthesize and write WAV soundtrack
    wav_path = AUDIO_DIR / "ep01_master_mix.wav"
    stereo = synthesize_soundtrack(total_sec, timeline, voice_tracks)
    pcm16 = np.clip(stereo * 32767.0, -32768, 32767).astype(np.int16)
    import wave

    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm16.tobytes())
    print(f"Master audio mix written: {wav_path}")

    intro_card = make_card_frame("末班地铁的倒影", "第一集", "EPISODE 01  ·  FRAME ROOM")
    outro_card = make_card_frame("未完待续", "下 一 站 ， 换 我 下 车 了", "TO BE CONTINUED")

    # Stream raw BGR frames straight into ffmpeg H.264 + AAC muxer
    ffmpeg_cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "warning",
        "-f",
        "rawvideo",
        "-vcodec",
        "rawvideo",
        "-pix_fmt",
        "bgr24",
        "-s",
        f"{WIDTH}x{HEIGHT}",
        "-r",
        str(FPS),
        "-i",
        "-",
        "-i",
        str(wav_path),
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
        "-shortest",
        str(OUT_VIDEO),
    ]

    proc = subprocess.Popen(ffmpeg_cmd, stdin=subprocess.PIPE)
    assert proc.stdin is not None

    def get_shot_frame(entry: dict, local_t: float) -> np.ndarray:
        z0, z1, px0, py0, px1, py1, ease = entry["choreo"]
        prog = max(0.0, min(1.0, local_t / entry["duration"]))
        flash = 0.0
        if entry["shot"] == 2 and 0.20 <= local_t <= 0.55:
            flash = 0.14 * math.sin(math.pi * (local_t - 0.20) / 0.35)
        elif entry["shot"] == 6 and 0.30 <= local_t <= 0.65:
            flash = 0.12 * math.sin(math.pi * (local_t - 0.30) / 0.35)

        frame = render_camera_frame(entry["src"], prog, z0, z1, px0, py0, px1, py1, ease=ease, flash=flash)
        # Apply subtle cinema vignette + bottom gradient
        frame = (frame.astype(np.float32) * (1.0 - vignette)).astype(np.uint8)

        # Render active subtitle cue
        for cue in entry["cues"]:
            if cue["t0"] <= local_t <= cue["t1"]:
                fade_in = min(1.0, (local_t - cue["t0"]) / 0.14)
                fade_out = min(1.0, (cue["t1"] - local_t) / 0.14)
                frame = composite_subtitle(frame, cue["rgba"], min(fade_in, fade_out))
                break
        return frame

    try:
        for fidx in range(total_frames):
            now = fidx / FPS

            if now < INTRO_DUR:
                # Intro card with fade-in and crossfade into Shot 1
                fade_in = min(1.0, now / 0.5)
                card = (intro_card.astype(np.float32) * fade_in).astype(np.uint8)
                if now > INTRO_DUR - XFADE:
                    u = smoothstep((now - (INTRO_DUR - XFADE)) / XFADE)
                    s1_frame = get_shot_frame(timeline[0], 0.0)
                    frame = cv2.addWeighted(card, 1.0 - u, s1_frame, u, 0.0)
                else:
                    frame = card
            elif now >= timeline[-1]["end"]:
                # Hard suspense cut to black, then subtle "未完待续" fade-in & fade-out
                ot = now - timeline[-1]["end"]
                if ot < 0.35:
                    frame = np.zeros((HEIGHT, WIDTH, 3), dtype=np.uint8)
                else:
                    fade_in = min(1.0, (ot - 0.35) / 0.45)
                    fade_out = min(1.0, max(0.0, (OUTRO_DUR - ot) / 0.45))
                    alpha = min(fade_in, fade_out)
                    frame = (outro_card.astype(np.float32) * alpha).astype(np.uint8)
            else:
                # Find active shot
                idx = 0
                for i, entry in enumerate(timeline):
                    if entry["start"] <= now < entry["end"]:
                        idx = i
                        break
                entry = timeline[idx]
                local_t = now - entry["start"]
                frame = get_shot_frame(entry, local_t)

                # Smooth crossfade between shots (except hard dramatic cut into Shot 4!)
                if idx > 0 and entry["shot"] != 4 and local_t < XFADE:
                    prev = timeline[idx - 1]
                    u = smoothstep(local_t / XFADE)
                    prev_frame = get_shot_frame(prev, prev["duration"])
                    frame = cv2.addWeighted(prev_frame, 1.0 - u, frame, u, 0.0)

            proc.stdin.write(frame.tobytes())
    finally:
        proc.stdin.close()
        ret = proc.wait()
        if ret != 0:
            raise RuntimeError(f"ffmpeg failed with exit code {ret}")

    print(f"Rendered successfully: {OUT_VIDEO} ({OUT_VIDEO.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
