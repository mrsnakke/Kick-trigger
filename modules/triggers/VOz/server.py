import asyncio
import os
import tempfile

import requests
from fastapi import FastAPI, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse
from faster_whisper import WhisperModel

BACKEND_URL = os.environ.get("BACKEND_URL", "http://localhost:3000").rstrip("/")
BACKEND_TIMEOUT = float(os.environ.get("BACKEND_TIMEOUT", "60"))

WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "base")
WHISPER_DEVICE = os.environ.get("WHISPER_DEVICE", "cpu")
WHISPER_COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE_TYPE", "int8")
WHISPER_LANGUAGE = os.environ.get("WHISPER_LANGUAGE", "es") or None
WHISPER_BEAM_SIZE = int(os.environ.get("WHISPER_BEAM_SIZE", "1"))
WHISPER_VAD = os.environ.get("WHISPER_VAD", "false").lower() in ("1", "true", "yes", "on")
WHISPER_INITIAL_PROMPT = os.environ.get(
    "WHISPER_INITIAL_PROMPT",
    "Transcripción en español de un stream de videojuegos. "
    "Nombres propios: Grim, Snak, MrsnakeVT, Strinova, Kick.",
)
MAX_AUDIO_BYTES = int(os.environ.get("VOICE_MAX_AUDIO_MB", "25")) * 1024 * 1024
ALLOWED_SUFFIXES = {".webm", ".wav", ".ogg", ".mp4", ".m4a", ".mp3"}

app = FastAPI()
model = WhisperModel(WHISPER_MODEL, device=WHISPER_DEVICE, compute_type=WHISPER_COMPUTE_TYPE)

clients: set[WebSocket] = set()
loop: asyncio.AbstractEventLoop = None
transcribe_lock: asyncio.Lock = None


async def broadcast(msg: str):
    for ws in list(clients):
        try:
            await ws.send_text(msg)
        except Exception:
            clients.discard(ws)


def _transcribe_sync(path: str) -> str:
    kwargs = {
        "language": WHISPER_LANGUAGE,
        "beam_size": WHISPER_BEAM_SIZE,
        "vad_filter": WHISPER_VAD,
        "condition_on_previous_text": False,
        "without_timestamps": True,
        "initial_prompt": WHISPER_INITIAL_PROMPT,
    }
    if WHISPER_VAD:
        # Más permisivo que el default: el audio ya viene de push-to-talk.
        kwargs["vad_parameters"] = {
            "threshold": 0.35,
            "min_speech_duration_ms": 100,
            "speech_pad_ms": 300,
        }
    segments, _ = model.transcribe(path, **kwargs)
    return " ".join(segment.text.strip() for segment in segments).strip()


async def _transcribe(path: str) -> str:
    global transcribe_lock
    if transcribe_lock is None:
        transcribe_lock = asyncio.Lock()
    # Whisper es CPU-bound y el modelo no es thread-safe: una transcripción a la vez.
    async with transcribe_lock:
        return await asyncio.to_thread(_transcribe_sync, path)


async def _save_upload(file: UploadFile) -> str:
    data = await file.read()
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio demasiado grande")
    suffix = os.path.splitext(file.filename or "")[1].lower()
    if suffix not in ALLOWED_SUFFIXES:
        suffix = ".webm"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(data)
        return tmp.name


@app.websocket("/ws")
async def websocket_endpoint(ws: WebSocket):
    await ws.accept()
    clients.add(ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        clients.discard(ws)


@app.post("/hotkey")
async def hotkey(request: Request):
    body = await request.json()
    event = body.get("event")
    if event in ("start", "stop"):
        await broadcast(event)
    return {"ok": True}


@app.post("/transcribe")
async def transcribe(file: UploadFile):
    tmp_path = await _save_upload(file)
    try:
        text = await _transcribe(tmp_path)
    except Exception as e:
        return {"text": "", "error": "Error transcribiendo: " + str(e)}
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
    return {"text": text}


@app.post("/ask")
async def ask(file: UploadFile):
    tmp_path = await _save_upload(file)
    try:
        text = await _transcribe(tmp_path)
    except Exception as e:
        return {"text": "", "reply": "", "error": "Error transcribiendo: " + str(e)}
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass

    if not text:
        return {"text": "", "reply": ""}

    try:
        # requests es bloqueante; to_thread evita congelar el event loop de FastAPI.
        r = await asyncio.to_thread(
            requests.post,
            f"{BACKEND_URL}/api/voice-chat/ask",
            json={"text": text},
            timeout=BACKEND_TIMEOUT,
        )
        try:
            data = r.json()
        except ValueError:
            data = {}
        if not isinstance(data, dict):
            data = {}
        if not r.ok:
            return {
                "text": text,
                "reply": "",
                "error": data.get("error") or f"Backend HTTP {r.status_code}",
            }
        return {"text": text, "reply": data.get("text", "")}
    except requests.exceptions.Timeout:
        return {"text": text, "reply": "", "error": "El backend tardó demasiado en responder"}
    except Exception as e:
        return {"text": text, "reply": "", "error": str(e)}


@app.post("/shutdown")
async def shutdown():
    # Permite que el dashboard cierre también un VOz abierto a mano (start.bat).
    # Se responde primero y se apaga en el próximo tick del event loop.
    asyncio.get_running_loop().call_later(0.2, os._exit, 0)
    return {"ok": True}


@app.get("/")
async def index():
    return FileResponse("index.html")


@app.on_event("startup")
async def startup():
    global loop, transcribe_lock
    loop = asyncio.get_running_loop()
    transcribe_lock = asyncio.Lock()
    print(
        f"[VOZ] Whisper {WHISPER_MODEL} ({WHISPER_DEVICE}/{WHISPER_COMPUTE_TYPE}) listo — "
        f"idioma={WHISPER_LANGUAGE or 'auto'}, beam={WHISPER_BEAM_SIZE}, vad={WHISPER_VAD}"
    )


@app.on_event("shutdown")
async def shutdown():
    pass
