#!/usr/bin/env python3
"""
Генератор ресурсов для партии вирусных рилсов Блоккера:
1. Рабочие QR-коды (public/reels-gen/qr-<slug>.png) с проверкой декодирования через OpenCV.
2. Авторские процедурные звуковые эффекты и фоновые биты (public/reels-gen/sfx/*.wav).
3. Озвучка + точные пословные тайминги (public/reels-gen/voice/<id>/<seg>.mp3 и src/reels/timing/<id>-timing.json).
   - При наличии ELEVENLABS_API_KEY (в env или studio/cartoon/.env.local) использует ElevenLabs /with-timestamps.
   - Без ключа автоматически использует локальный нейро-TTS (edge-tts, ru-RU-DmitryNeural, +12%) с WordBoundary.
"""
from __future__ import annotations

import asyncio
import base64
import json
import math
import os
import pathlib
import random
import re
import shutil
import struct
import subprocess
import sys
import urllib.error
import urllib.request
import wave

import cv2
import qrcode

FPS = 30
SAMPLE_RATE = 44100
EDGE_VOICE = "ru-RU-DmitryNeural"
EDGE_RATE = "+12%"
FALLBACK_ELEVEN_VOICE = "3EuKHIEZbSzrHGNmdYsx"  # Nikolay (проверенный голос из art/voice-samples/README.md)

STUDIO_ROOT = pathlib.Path(__file__).resolve().parents[2]
MANIFEST_PATH = STUDIO_ROOT / "reels-pack" / "reels-manifest.json"
GEN_DIR = STUDIO_ROOT / "public" / "reels-gen"
SFX_DIR = GEN_DIR / "sfx"
VOICE_DIR = GEN_DIR / "voice"
TIMING_DIR = STUDIO_ROOT / "src" / "reels" / "timing"


def load_env_local() -> dict[str, str]:
    env: dict[str, str] = {}
    env_file = STUDIO_ROOT / ".env.local"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def get_env(key: str, file_env: dict[str, str], default: str = "") -> str:
    return os.environ.get(key) or file_env.get(key) or default


def _find_compositor_bin(name: str) -> str | None:
    candidates = [
        STUDIO_ROOT / "node_modules" / "@remotion" / "compositor-win32-x64-msvc" / f"{name}.exe",
        STUDIO_ROOT / "node_modules" / "@remotion" / "compositor-linux-x64-gnu" / name,
        STUDIO_ROOT / "node_modules" / "@remotion" / "compositor-linux-x64-musl" / name,
    ]
    for path in candidates:
        if path.exists():
            return str(path)
    return shutil.which(name)


def find_ffprobe() -> str | None:
    return _find_compositor_bin("ffprobe")


def find_ffmpeg() -> str | None:
    return _find_compositor_bin("ffmpeg")


def probe_duration_sec(mp3_path: pathlib.Path, ffprobe: str | None) -> float:
    if ffprobe:
        out = subprocess.check_output(
            [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(mp3_path)],
            text=True,
        ).strip()
        if out:
            return float(out)
    raise RuntimeError(f"Не удалось определить длительность аудио: {mp3_path}")


def clean_word(text: str) -> str:
    return re.sub(r"^[«\"'(\[]+|[»\"')\].,:!?…—–-]+$", "", text.strip())


def format_subtitle_word(raw: str, accent_set: set[str]) -> tuple[str, bool]:
    w = clean_word(raw)
    if not w:
        return "", False
    low = w.lower()
    if low in ("блоккер", "блоккера", "блоккере", "блоккеру", "блоккером"):
        return "Блоккер" + w[len("блоккер"):], True
    if low == "qr-код":
        return "QR-код", True
    is_accent = low in accent_set
    return low, is_accent


# ──────────────────── 1. QR-коды ────────────────────
def generate_qr(slug: str, url: str) -> pathlib.Path:
    GEN_DIR.mkdir(parents=True, exist_ok=True)
    out_path = GEN_DIR / f"qr-{slug}.png"
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_H,
        box_size=14,
        border=4,
    )
    qr.add_data(url)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#141311", back_color="#FBFAF7").convert("RGB")
    img = img.resize((640, 640))
    img.save(out_path)

    detector = cv2.QRCodeDetector()
    mat = cv2.imread(str(out_path))
    decoded, _, _ = detector.detectAndDecode(mat)
    if decoded != url:
        raise RuntimeError(f"QR self-check failed for {out_path}: got '{decoded}', expected '{url}'")
    print(f"[QR OK] {out_path.name} -> {decoded}")
    return out_path


# ──────────────────── 2. Авторские WAV SFX и биты ────────────────────
def write_wav(path: pathlib.Path, samples: list[float]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        frames = bytearray()
        for s in samples:
            clamped = max(-0.98, min(0.98, s))
            frames.extend(struct.pack("<h", int(clamped * 32767)))
        wf.writeframes(bytes(frames))


def generate_sfx_and_beats() -> None:
    SFX_DIR.mkdir(parents=True, exist_ok=True)
    rng = random.Random(42)

    # pop.wav — упругий поп появления
    n = int(0.14 * SAMPLE_RATE)
    pop = []
    phase = 0.0
    for i in range(n):
        t = i / SAMPLE_RATE
        freq = 260 + 540 * math.exp(-t * 28)
        phase += 2 * math.pi * freq / SAMPLE_RATE
        env = math.exp(-t * 26) * min(1.0, t / 0.004)
        pop.append(0.65 * env * math.sin(phase))
    write_wav(SFX_DIR / "pop.wav", pop)

    # whoosh.wav — резкий свуш смены плана и «нырка в экран»
    n = int(0.32 * SAMPLE_RATE)
    whoosh = []
    lp = 0.0
    for i in range(n):
        t = i / n
        env = math.sin(math.pi * t) ** 1.4
        alpha = 0.04 + 0.36 * math.sin(math.pi * t)
        lp = lp + alpha * ((rng.random() * 2 - 1) - lp)
        whoosh.append(0.8 * env * lp)
    write_wav(SFX_DIR / "whoosh.wav", whoosh)

    # click.wav — чёткий клик по кнопке интерфейса
    n = int(0.06 * SAMPLE_RATE)
    click = []
    for i in range(n):
        t = i / SAMPLE_RATE
        env = math.exp(-t * 140)
        click.append(0.75 * env * (math.sin(2 * math.pi * 1650 * t) + 0.4 * (rng.random() * 2 - 1)))
    write_wav(SFX_DIR / "click.wav", click)

    # tick.wav — тик таймера
    n = int(0.045 * SAMPLE_RATE)
    tick = [0.55 * math.exp(-(i / SAMPLE_RATE) * 160) * math.sin(2 * math.pi * 2100 * i / SAMPLE_RATE) for i in range(n)]
    write_wav(SFX_DIR / "tick.wav", tick)

    # ding.wav — приятное уведомление / верный ответ
    n = int(0.45 * SAMPLE_RATE)
    ding = []
    for i in range(n):
        t = i / SAMPLE_RATE
        env = math.exp(-t * 7.5) * min(1.0, t / 0.005)
        ding.append(0.45 * env * (math.sin(2 * math.pi * 880 * t) + 0.65 * math.sin(2 * math.pi * 1318.5 * t)))
    write_wav(SFX_DIR / "ding.wav", ding)

    # buzz.wav — комедийный промах / ошибка
    n = int(0.28 * SAMPLE_RATE)
    buzz = []
    for i in range(n):
        t = i / SAMPLE_RATE
        f0 = 155 if t < 0.12 else 118
        sq = 1.0 if math.sin(2 * math.pi * f0 * t) >= 0 else -1.0
        env = math.exp(-t * 7.0) * min(1.0, t / 0.004)
        buzz.append(0.32 * env * (0.65 * sq + 0.35 * math.sin(2 * math.pi * f0 * 2 * t)))
    write_wav(SFX_DIR / "buzz.wav", buzz)

    # beat-tech.wav — динамичный пульс-бит 128 BPM (4 такта = 7.5 с, бесшовный цикл)
    bpm_t = 128.0
    beat_sec = 60.0 / bpm_t
    total_sec = beat_sec * 16
    n = int(total_sec * SAMPLE_RATE)
    notes_t = [110.0, 110.0, 130.81, 98.0]
    tech = []
    for i in range(n):
        t = i / SAMPLE_RATE
        step = int(t / (beat_sec / 2))
        st = t - step * (beat_sec / 2)
        bt = t % beat_sec
        kick = 0.0
        if step % 2 == 0:
            kick = 0.52 * math.exp(-bt * 18) * math.sin(2 * math.pi * (55 + 95 * math.exp(-bt * 24)) * bt)
        hat = 0.11 * math.exp(-st * 60) * (rng.random() * 2 - 1) if step % 2 == 1 else 0.0
        base_f = notes_t[(step // 4) % len(notes_t)]
        bass = 0.18 * math.exp(-st * 10) * math.sin(2 * math.pi * base_f * t)
        pulse = 0.08 * math.exp(-st * 18) * math.sin(2 * math.pi * base_f * 4 * t)
        tech.append(kick + hat + bass + pulse)
    write_wav(SFX_DIR / "beat-tech.wav", tech)

    # beat-comedy.wav — лёгкий ироничный пиццикато-грув 116 BPM (4 такта, бесшовный цикл)
    bpm_c = 116.0
    bc = 60.0 / bpm_c
    total_c = bc * 16
    nc = int(total_c * SAMPLE_RATE)
    pizz_seq = [196.0, 246.94, 293.66, 246.94, 174.61, 220.0, 261.63, 220.0]
    comedy = []
    for i in range(nc):
        t = i / SAMPLE_RATE
        step = int(t / (bc / 2))
        st = t - step * (bc / 2)
        bt = t % bc
        kick = 0.34 * math.exp(-bt * 20) * math.sin(2 * math.pi * (68 + 80 * math.exp(-bt * 30)) * bt) if step % 4 == 0 else 0.0
        snap = 0.12 * math.exp(-st * 45) * (rng.random() * 2 - 1) if step % 4 == 2 else 0.0
        pf = pizz_seq[step % len(pizz_seq)]
        pizz = 0.22 * math.exp(-st * 13) * (math.sin(2 * math.pi * pf * t) + 0.35 * math.sin(2 * math.pi * pf * 2 * t))
        comedy.append(kick + snap + pizz)
    write_wav(SFX_DIR / "beat-comedy.wav", comedy)
    print(f"[SFX OK] Сгенерировано 8 файлов WAV в {SFX_DIR}")


# ──────────────────── 3. Озвучка (ElevenLabs или edge-tts) ────────────────────
def resolve_eleven_voice_id(api_key: str, explicit_id: str) -> str:
    if explicit_id:
        return explicit_id
    req = urllib.request.Request(
        "https://api.elevenlabs.io/v1/voices",
        headers={"xi-api-key": api_key},
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        for v in data.get("voices", []):
            if "makos" in str(v.get("name", "")).lower():
                print(f"[TTS] Найден фирменный голос Makos: {v.get('voice_id')}")
                return str(v["voice_id"])
    except Exception as exc:
        print(f"[TTS WARN] Не удалось запросить список голосов ElevenLabs: {exc}")
    return FALLBACK_ELEVEN_VOICE


def synth_elevenlabs(text: str, out_mp3: pathlib.Path, api_key: str, voice_id: str, model_id: str) -> list[tuple[str, float, float]]:
    url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/with-timestamps"
    payload = {
        "text": text,
        "model_id": model_id,
        "voice_settings": {"stability": 0.45, "similarity_boost": 0.78, "style": 0.15},
    }
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"xi-api-key": api_key, "Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    out_mp3.write_bytes(base64.b64decode(data["audio_base64"]))

    align = data.get("alignment") or data.get("normalized_alignment") or {}
    chars = align.get("characters", [])
    starts = align.get("character_start_times_seconds", [])
    ends = align.get("character_end_times_seconds", [])
    words: list[tuple[str, float, float]] = []
    buf = ""
    w_start = None
    w_end = None
    for ch, s, e in zip(chars, starts, ends):
        if ch.isspace():
            if buf and w_start is not None and w_end is not None:
                words.append((buf, float(w_start), float(w_end)))
            buf = ""
            w_start = None
            w_end = None
        else:
            if w_start is None:
                w_start = s
            w_end = e
            buf += ch
    if buf and w_start is not None and w_end is not None:
        words.append((buf, float(w_start), float(w_end)))
    return words


async def synth_edge_tts(text: str, out_mp3: pathlib.Path) -> list[tuple[str, float, float]]:
    import edge_tts  # type: ignore

    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    comm = edge_tts.Communicate(text, voice=EDGE_VOICE, rate=EDGE_RATE, boundary="WordBoundary")
    words: list[tuple[str, float, float]] = []
    audio_chunks = bytearray()
    async for chunk in comm.stream():
        if chunk["type"] == "audio":
            audio_chunks.extend(chunk["data"])
        elif chunk["type"] == "WordBoundary":
            s = chunk["offset"] / 10_000_000.0
            d = chunk["duration"] / 10_000_000.0
            words.append((chunk["text"], s, s + d))
    out_mp3.write_bytes(bytes(audio_chunks))
    return words


def synth_windows_sapi(text: str, out_mp3: pathlib.Path, ffmpeg: str | None) -> list[tuple[str, float, float]]:
    if os.name != "nt":
        raise RuntimeError("Windows SAPI недоступен вне Windows; задайте ELEVENLABS_API_KEY.")
    wav_path = out_mp3.with_suffix(".tmp.wav")
    words_json_path = out_mp3.with_suffix(".words.json")
    text_path = out_mp3.with_suffix(".txt")
    text_path.write_text(text, encoding="utf-8")
    t_esc = str(text_path).replace("'", "''")
    w_esc = str(wav_path).replace("'", "''")
    j_esc = str(words_json_path).replace("'", "''")
    ps_script = f"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice('Microsoft Irina Desktop')
$s.Rate = 3
$words = New-Object System.Collections.ArrayList
$s.add_SpeakProgress({{
  param($sender, $e)
  [void]$words.Add(@{{ text = $e.Text; start = $e.AudioPosition.TotalSeconds }})
}})
$text = [System.IO.File]::ReadAllText('{t_esc}', [System.Text.Encoding]::UTF8)
$s.SetOutputToWaveFile('{w_esc}')
$s.Speak($text)
$s.SetOutputToNull()
$s.Dispose()
$json = ConvertTo-Json -InputObject $words -Compress
[System.IO.File]::WriteAllText('{j_esc}', $json, [System.Text.Encoding]::UTF8)
"""
    subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_script],
        check=True,
        stdout=subprocess.DEVNULL,
    )
    if not ffmpeg:
        raise RuntimeError("ffmpeg не найден для конвертации SAPI WAV в MP3")
    subprocess.run(
        [ffmpeg, "-y", "-loglevel", "error", "-i", str(wav_path), "-ar", "44100", "-ac", "1", "-b:a", "128k", str(out_mp3)],
        check=True,
    )
    raw_items = json.loads(words_json_path.read_text(encoding="utf-8-sig")) if words_json_path.exists() else []
    if isinstance(raw_items, dict):
        raw_items = [raw_items]
    total_sec = probe_duration_sec(out_mp3, find_ffprobe())
    words: list[tuple[str, float, float]] = []
    for i, item in enumerate(raw_items):
        s_sec = float(item["start"])
        e_sec = float(raw_items[i + 1]["start"]) if i + 1 < len(raw_items) else total_sec
        words.append((str(item["text"]), s_sec, max(s_sec + 0.1, e_sec)))
    for p in (wav_path, words_json_path, text_path):
        if p.exists():
            p.unlink()
    return words


async def build_all_voices(manifest: dict, file_env: dict[str, str], require_eleven: bool = False) -> None:
    ffprobe = find_ffprobe()
    ffmpeg = find_ffmpeg()
    api_key = get_env("ELEVENLABS_API_KEY", file_env)
    use_eleven = bool(api_key)
    if require_eleven and not use_eleven:
        print("ОШИБКА: передан флаг --require-elevenlabs, но ELEVENLABS_API_KEY не задан.", file=sys.stderr)
        sys.exit(2)
    voice_id = ""
    model_id = get_env("ELEVENLABS_MODEL_ID", file_env, "eleven_multilingual_v2")
    engine_name = "elevenlabs"
    edge_available = True
    if use_eleven:
        voice_id = resolve_eleven_voice_id(api_key, get_env("ELEVENLABS_VOICE_ID", file_env))
        print(f"[TTS] Режим: ElevenLabs ({model_id}, voice_id={voice_id})")
    else:
        print(f"[TTS] ELEVENLABS_API_KEY не задан — пробуем edge-tts ({EDGE_VOICE}, {EDGE_RATE}), резерв: Windows SAPI (Microsoft Irina Desktop)")
        engine_name = "edge-tts"

    TIMING_DIR.mkdir(parents=True, exist_ok=True)

    for reel in manifest["reels"]:
        rid = reel["id"]
        reel_voice_dir = VOICE_DIR / rid
        reel_voice_dir.mkdir(parents=True, exist_ok=True)
        cursor = 0
        out_segments = []
        out_words = []

        for seg in reel["segments"]:
            sid = seg["id"]
            text = seg["text"]
            accent_set = {a.lower() for a in seg.get("accent", [])}
            mp3_path = reel_voice_dir / f"{sid}.mp3"
            rel_file = f"reels-gen/voice/{rid}/{sid}.mp3"

            if use_eleven:
                raw_words = synth_elevenlabs(text, mp3_path, api_key, voice_id, model_id)
            elif edge_available:
                try:
                    raw_words = await synth_edge_tts(text, mp3_path)
                except Exception as exc:
                    print(f"[TTS WARN] edge-tts недоступен ({type(exc).__name__}), переключаемся на офлайн Windows SAPI для всей партии.")
                    edge_available = False
                    engine_name = "windows-sapi"
                    raw_words = synth_windows_sapi(text, mp3_path, ffmpeg)
            else:
                raw_words = synth_windows_sapi(text, mp3_path, ffmpeg)

            dur_sec = probe_duration_sec(mp3_path, ffprobe)
            dur_frames = max(12, math.ceil(dur_sec * FPS))

            seg_words = []
            for raw_w, s_sec, e_sec in raw_words:
                word_txt, is_accent = format_subtitle_word(raw_w, accent_set)
                if not word_txt:
                    continue
                wf = cursor + int(round(s_sec * FPS))
                wt = max(wf + 3, cursor + int(round(e_sec * FPS)))
                seg_words.append({"word": word_txt, "from": wf, "to": wt, "accent": is_accent})

            # Сглаживаем микродыры между соседними словами внутри фразы для плавной смены субтитров
            for i in range(len(seg_words) - 1):
                if seg_words[i + 1]["from"] - seg_words[i]["to"] <= 6:
                    seg_words[i]["to"] = seg_words[i + 1]["from"]

            out_words.extend(seg_words)
            out_segments.append({
                "id": sid,
                "file": rel_file,
                "text": text,
                "from": cursor,
                "durationInFrames": dur_frames,
                "end": cursor + dur_frames,
            })
            cursor += dur_frames + int(seg.get("pauseAfterFrames", 8))

        # Добавляем короткий финальный буфер 6 кадров на чистую петлю
        total_frames = cursor + 6
        timing_doc = {
            "id": rid,
            "engine": engine_name,
            "voice": voice_id if use_eleven else (EDGE_VOICE if engine_name == "edge-tts" else "Microsoft Irina Desktop"),
            "fps": FPS,
            "durationInFrames": total_frames,
            "durationSec": round(total_frames / FPS, 2),
            "segments": out_segments,
            "words": out_words,
        }
        timing_path = TIMING_DIR / f"{rid}-timing.json"
        timing_path.write_text(json.dumps(timing_doc, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[VOICE OK] {rid}: {len(out_segments)} сегм., {len(out_words)} слов, {total_frames} кадров ({timing_doc['durationSec']} с)")


def main() -> None:
    require_eleven = "--require-elevenlabs" in sys.argv[1:]
    file_env = load_env_local()
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    for reel in manifest["reels"]:
        generate_qr(reel["slug"], reel["qrUrl"])
    generate_sfx_and_beats()
    asyncio.run(build_all_voices(manifest, file_env, require_eleven=require_eleven))
    print("\nГОТОВО: QR-коды, SFX, биты, озвучка и тайминги собраны.")


if __name__ == "__main__":
    main()
