#!/usr/bin/env python3.11
"""把即梦「约个小酒」循环视频抠成透明底 GIF（≥25fps），并补回顶部黄橙光芒。"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation

ROOT = Path(__file__).resolve().parent.parent
SWIFT_SRC = ROOT / "scripts/vision-cutout.swift"
DEFAULT_SRC = Path.home() / "Downloads" / (
    "jimeng-2026-08-29-2469-基于原图制作 3 秒无缝循环动画。"
    "保持原图尺寸、构图、文字“约个小酒”、啤酒杯、....mp4"
)
FPS = 25
SIZE = 480
VISION_BIN = Path("/tmp/vision-cutout")


def video_tag(src: Path) -> str:
    parts = src.name.split("-")
    for i, part in enumerate(parts):
        if part.isdigit() and len(part) == 4 and not part.startswith("20"):
            return part
        if (
            i >= 3
            and part.isdigit()
            and len(part) == 4
            and parts[i - 3].isdigit()
            and len(parts[i - 3]) == 4
        ):
            return part
    return src.stem[:16]


def run(cmd: list[str]) -> None:
    subprocess.check_call(cmd)


def ensure_vision() -> Path:
    if VISION_BIN.exists():
        return VISION_BIN
    run(["swiftc", "-O", "-o", str(VISION_BIN), str(SWIFT_SRC)])
    return VISION_BIN


def neon_mask(rgb: np.ndarray) -> np.ndarray:
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    chroma = rgb.max(axis=2) - rgb.min(axis=2)
    yellow = (r > 135) & (g > 65) & (r > b + 22) & ((r + g) > b * 2.2) & (chroma > 32)
    h, w = r.shape
    wm = np.zeros((h, w), dtype=bool)
    wm[0 : int(h * 0.12), 0 : int(w * 0.24)] = True
    return binary_dilation(yellow & ~wm, iterations=2)


def restore_subject(orig_path: Path, vision_path: Path, out_path: Path) -> None:
    orig = np.array(Image.open(orig_path).convert("RGBA"))
    vision = np.array(Image.open(vision_path).convert("RGBA"))
    rgb = orig[:, :, :3].astype(np.float32)
    r, g, b = rgb[:, :, 0], rgb[:, :, 1], rgb[:, :, 2]
    chroma = rgb.max(axis=2) - rgb.min(axis=2)
    lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
    neon = neon_mask(rgb)
    alpha = np.maximum(vision[:, :, 3].astype(np.float32), np.where(neon, 255, 0))
    gray = (chroma < 18) & (lum > 100) & (lum < 190) & ~neon
    near = binary_dilation(alpha < 20, iterations=3)
    alpha[gray & near] = 0
    h, w = r.shape
    wm = (slice(0, int(h * 0.12)), slice(0, int(w * 0.24)))
    leftover = (chroma[wm] < 32) & (lum[wm] > 88) & ~neon[wm]
    alpha[wm] = np.where(leftover, 0, alpha[wm])
    orig[:, :, 3] = alpha.astype(np.uint8)
    Image.fromarray(orig).save(out_path)


def main() -> None:
    src = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_SRC
    if not src.exists():
        raise SystemExit(f"找不到视频: {src}")

    tag = video_tag(src)
    out_gif = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / f"events/assets/tonight-drink-entry-{tag}.gif"
    raw_dir = Path(f"/tmp/tonight-drink-raw-{tag}")
    vision_dir = Path(f"/tmp/tonight-drink-vision-{tag}")
    cut_dir = Path(f"/tmp/tonight-drink-restored-{tag}")

    work = Path(tempfile.mkdtemp(prefix="tonight-drink-gif-"))
    try:
        raw_dir.mkdir(parents=True, exist_ok=True)
        if not list(raw_dir.glob("frame-*.png")):
            run([
                "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
                "-i", str(src),
                "-fps_mode", "passthrough",
                "-an",
                str(raw_dir / "frame-%03d.png"),
            ])
        frames = sorted(raw_dir.glob("frame-*.png"))
        if not frames:
            raise SystemExit("没有抽出帧")

        vision_dir.mkdir(parents=True, exist_ok=True)
        bin_path = ensure_vision()
        for frame in frames:
            vis = vision_dir / frame.name
            if not vis.exists():
                run([str(bin_path), str(frame), str(vis)])

        shutil.rmtree(cut_dir, ignore_errors=True)
        cut_dir.mkdir(parents=True, exist_ok=True)
        for frame in frames:
            restore_subject(frame, vision_dir / frame.name, cut_dir / frame.name)

        out_gif.parent.mkdir(parents=True, exist_ok=True)
        scale = f"scale={SIZE}:{SIZE}:flags=lanczos"
        run([
            "ffmpeg", "-y", "-hide_banner", "-loglevel", "error",
            "-framerate", str(FPS),
            "-i", str(cut_dir / "frame-%03d.png"),
            "-filter_complex",
            f"[0:v]{scale},split[a][b];[a]palettegen=reserve_transparent=1:max_colors=255[p];"
            "[b][p]paletteuse=dither=sierra2_4a:alpha_threshold=40:diff_mode=rectangle",
            "-loop", "0",
            str(out_gif),
        ])
        kb = out_gif.stat().st_size / 1024
        print(f"wrote {out_gif} ({kb:.0f} KB, {len(frames)} frames @ {FPS}fps)")
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    main()
