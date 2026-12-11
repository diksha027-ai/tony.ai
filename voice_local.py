"""Persistent local XTTS-v2 worker for Tony AI (newline-delimited JSON)."""
import contextlib
import json
import os
import subprocess
import sys
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent
os.environ["TTS_HOME"] = str(ROOT / ".tts")
SOURCE_MP3 = ROOT / "voice-preview.mp3"
SPEAKER_WAV = ROOT / "tony_sample.wav"
OUTPUT_WAV = ROOT / "output.wav"
MODEL_NAME = "tts_models/multilingual/multi-dataset/xtts_v2"
lock = threading.Lock()


def emit(message):
    sys.stdout.write(json.dumps(message, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def prepare_speaker_clip():
    if not SOURCE_MP3.exists():
        raise FileNotFoundError("voice-preview.mp3 is missing from the Tony AI project folder.")
    if SPEAKER_WAV.exists() and SPEAKER_WAV.stat().st_mtime >= SOURCE_MP3.stat().st_mtime:
        return
    import imageio_ffmpeg

    ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
    command = [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-i", str(SOURCE_MP3), "-ac", "1", "-ar", "24000", str(SPEAKER_WAV)]
    subprocess.run(command, check=True, capture_output=True, text=True, timeout=90)


def load_model():
    prepare_speaker_clip()
    import torch
    from TTS.api import TTS

    device = "cuda" if torch.cuda.is_available() else "cpu"
    with contextlib.redirect_stdout(sys.stderr):
        model = TTS(MODEL_NAME).to(device)
    return model, device


def main():
    model, device = load_model()
    if "--prepare" in sys.argv:
        print(f"XTTS-v2 is prepared on {device}. You can now start Tony with npm start.", file=sys.stderr)
        return
    emit({"ready": True, "device": device})

    for line in sys.stdin:
        request_id = ""
        try:
            request = json.loads(line)
            request_id = str(request.get("id", ""))
            text = str(request.get("text", "")).strip()
            if not request_id or not text or len(text) > 5000:
                raise ValueError("Voice text must contain 1 to 5,000 characters.")
            with lock, contextlib.redirect_stdout(sys.stderr):
                model.tts_to_file(text=text, speaker_wav=str(SPEAKER_WAV), language="en", file_path=str(OUTPUT_WAV))
            audio = OUTPUT_WAV.read_bytes()
            import base64

            emit({"id": request_id, "audio": base64.b64encode(audio).decode("ascii")})
        except Exception as error:  # Keep the worker alive after a bad utterance.
            emit({"id": request_id, "error": str(error)})


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        emit({"startupError": str(error)})
        sys.exit(1)
