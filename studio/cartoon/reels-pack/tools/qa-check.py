#!/usr/bin/env python3
"""
Автоматический QA готовых MP4-рилсов:
1. Разрешение 1080x1920, 30 fps, видеокодек h264, аудиокодек aac.
2. Длительность в целевом окне 20–50 с.
3. Реальный ненулевой уровень громкости (mean_volume > -45 dB).
4. Извлечение сжатого кадра из окна показа QrMagnetCard и декодирование QR через OpenCV.
"""
from __future__ import annotations

import json
import math
import pathlib
import re
import shutil
import struct
import subprocess
import sys
import wave

import cv2

STUDIO_ROOT = pathlib.Path(__file__).resolve().parents[2]
MANIFEST_PATH = STUDIO_ROOT / "reels-pack" / "reels-manifest.json"
OUT_DIR = STUDIO_ROOT / "out" / "reels"
TIMING_DIR = STUDIO_ROOT / "src" / "reels" / "timing"


def find_bin(name: str) -> str:
    candidates = [
        STUDIO_ROOT / "node_modules" / "@remotion" / "compositor-win32-x64-msvc" / f"{name}.exe",
        STUDIO_ROOT / "node_modules" / "@remotion" / "compositor-linux-x64-gnu" / name,
        STUDIO_ROOT / "node_modules" / "@remotion" / "compositor-linux-x64-musl" / name,
    ]
    for p in candidates:
        if p.exists():
            return str(p)
    found = shutil.which(name)
    if found:
        return found
    raise RuntimeError(f"Не найден бинарник {name}")


def parse_fps(raw: str) -> float:
    if "/" in raw:
        num, den = raw.split("/", 1)
        return float(num) / float(den) if float(den) else 0.0
    return float(raw)


def main() -> None:
    ffprobe = find_bin("ffprobe")
    ffmpeg = find_bin("ffmpeg")
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    detector = cv2.QRCodeDetector()
    failed = 0

    for reel in manifest["reels"]:
        rid = reel["id"]
        mp4 = OUT_DIR / reel["outputFile"]
        print(f"\n--- QA: {reel['outputFile']} ---")
        if not mp4.exists():
            print(f"FAIL: файл не найден: {mp4}")
            failed += 1
            continue

        info_raw = subprocess.check_output(
            [ffprobe, "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(mp4)],
            text=True,
        )
        info = json.loads(info_raw)
        v_stream = next((s for s in info["streams"] if s.get("codec_type") == "video"), None)
        a_stream = next((s for s in info["streams"] if s.get("codec_type") == "audio"), None)
        dur = float(info["format"]["duration"])
        size_mb = round(mp4.stat().st_size / (1024 * 1024), 2)

        errors = []
        if not v_stream:
            errors.append("нет видеопотока")
        else:
            w, h = int(v_stream["width"]), int(v_stream["height"])
            fps = parse_fps(v_stream["r_frame_rate"])
            vcodec = v_stream.get("codec_name")
            if (w, h) != (1080, 1920):
                errors.append(f"размер {w}x{h} != 1080x1920")
            if abs(fps - 30.0) > 0.1:
                errors.append(f"fps {fps:.2f} != 30")
            if vcodec != "h264":
                errors.append(f"видеокодек {vcodec} != h264")
        if not a_stream:
            errors.append("нет аудиопотока")
        elif a_stream.get("codec_name") != "aac":
            errors.append(f"аудиокодек {a_stream.get('codec_name')} != aac")
        if not (20.0 <= dur <= 50.0):
            errors.append(f"длительность {dur:.2f} с вне диапазона 20–50 с")

        tmp_wav = OUT_DIR / f"{rid}-qa-audio.wav"
        subprocess.run(
            [ffmpeg, "-y", "-loglevel", "error", "-i", str(mp4), "-vn", "-ac", "1", "-ar", "16000", "-acodec", "pcm_s16le", str(tmp_wav)],
            check=True,
        )
        with wave.open(str(tmp_wav), "rb") as wf:
            raw = wf.readframes(wf.getnframes())
        tmp_wav.unlink(missing_ok=True)
        samples = struct.unpack(f"<{len(raw) // 2}h", raw) if raw else ()
        if not samples:
            mean_db, max_db = -999.0, -999.0
        else:
            rms = math.sqrt(sum(s * s for s in samples) / len(samples)) / 32768.0
            peak = max(abs(s) for s in samples) / 32768.0
            mean_db = round(20.0 * math.log10(max(rms, 1e-9)), 2)
            max_db = round(20.0 * math.log10(max(peak, 1e-9)), 2)
        if mean_db < -45.0:
            errors.append(f"слишком тихий звук rms={mean_db} dB")

        timing = json.loads((TIMING_DIR / f"{rid}-timing.json").read_text(encoding="utf-8"))
        qr_seg = timing["segments"][reel["qrStartSegment"]]
        qr_mid_sec = (qr_seg["from"] + qr_seg["durationInFrames"] * 0.5) / 30.0
        frame_png = OUT_DIR / f"{rid}-qa-frame.png"
        subprocess.run(
            [ffmpeg, "-y", "-loglevel", "error", "-ss", f"{qr_mid_sec:.2f}", "-i", str(mp4), "-frames:v", "1", str(frame_png)],
            check=True,
        )
        mat = cv2.imread(str(frame_png))
        decoded, _, _ = detector.detectAndDecode(mat)
        if decoded != reel["qrUrl"]:
            errors.append(f"QR на {qr_mid_sec:.2f}с не совпал: got='{decoded}' expected='{reel['qrUrl']}'")

        if errors:
            print(f"FAIL ({size_mb} МБ, {dur:.2f}с): " + "; ".join(errors))
            failed += 1
        else:
            print(f"PASS: 1080x1920 30fps h264+aac | {dur:.2f}с | {size_mb} МБ | звук mean={mean_db} dB / max={max_db} dB | QR OK ({decoded})")

    if failed:
        print(f"\nИТОГ QA: ошибок {failed} из {len(manifest['reels'])}")
        sys.exit(1)
    print(f"\nИТОГ QA: ВСЕ {len(manifest['reels'])} РИЛСА ПРОШЛИ ПРОВЕРКУ!")


if __name__ == "__main__":
    main()
