# Módulo Voice Chat — Voz privada → Grim → TTS

Canal privado de comunicación por voz entre el streamer y Grim. El streamer habla,
Whisper transcribe, Grim responde y el TTS lee la respuesta en voz alta. **No se
envía nada al chat de Kick.**

## Arquitectura

```
Hotkey "+" → WebSocket /ws → grabar audio (MediaRecorder)
    → POST /ask → Whisper transcribe → POST /api/voice-chat/ask
    → vtuber.processMessage(skipChat=true) → DeepSeek responde → TTS lee
```

Dos procesos:

- **Python** (`modules/triggers/VOz/server.py`) — FastAPI + faster-whisper + hotkey/WS, puerto 8000
- **Node** (`server.js`) — endpoint `/api/voice-chat/ask`, reutiliza vtuber-ai, puerto 3000

El micrófono se **pre-calienta** al abrir la página: el permiso y el stream quedan listos
antes de que el streamer hable. Así se evita perder la primera sílaba al presionar `+`.

## Archivos

| Archivo | Rol |
|---|---|
| `modules/triggers/VOz/server.py` | Servidor Python: Whisper + WebSocket + POST al backend |
| `modules/triggers/VOz/index.html` | UI: botón mic, selector de micrófono, estado y log |
| `modules/triggers/VOz/requirements.txt` | Dependencias Python |
| `modules/triggers/VOz/start.bat` | Fallback manual para arrancar uvicorn |
| `server.js` | Endpoint `POST /api/voice-chat/ask`, auto-start y hotkey global |
| `modules/triggers/vtuber-ai/index.js` | `processMessage(..., skipChat)` — quinto parámetro |

## Endpoints

### Node backend (puerto 3000)

| Método | Ruta | Body | Respuesta |
|---|---|---|---|
| POST | `/api/voice-chat/ask` | `{ "text": "pregunta del streamer" }` | `{ "ok": true, "text": "respuesta de Grim" }` |
| GET | `/api/voice-chat/status` | — | `{ ok, running, port }` |
| POST | `/api/voice-chat/ask-recording` | FormData `file` | Proxy legacy hacia Python `/ask` |

### Python VOz (puerto 8000)

| Método | Ruta | Body | Respuesta |
|---|---|---|---|
| POST | `/ask` | FormData `file` (audio) | `{ "text": "transcripción", "reply": "respuesta Grim" }` |
| POST | `/transcribe` | FormData `file` (audio) | `{ "text": "transcripción" }` |
| POST | `/hotkey` | `{ "event": "start" \| "stop" }` | `{ "ok": true }` |
| GET | `/` | — | `index.html` |
| WS | `/ws` | — | `start`/`stop` (hotkey events) |

Los audios se guardan en un temporal con la extensión correcta (`.webm`, `.wav`, `.ogg`,
`.m4a`, etc.) y se borran después de transcribir. Límite por defecto: 25 MB.

## Flujo detallado

1. El streamer presiona `+` (hotkey global detectado por Node con `GetAsyncKeyState`)
   o hace click en el botón del micrófono.
2. Node envía `start`/`stop` por `POST /hotkey`; Python lo retransmite por WebSocket a la UI.
3. El navegador graba con `MediaRecorder` usando el micrófono pre-calentado.
4. Al soltar, el audio se envía a `POST /ask` de Python.
5. Python transcribe con `faster-whisper` en un hilo aparte (no bloquea el event loop).
6. Python hace POST a `http://localhost:3000/api/voice-chat/ask` en otro hilo.
7. Node llama `vtuber.processMessage('Streamowner', text, true, null, true)`:
   - `skipLog=true` — no loguea en memoria (conversación privada)
   - `skipChat=true` — no envía a chat de Kick
8. DeepSeek genera la respuesta, se procesan emociones VTS.
9. Se emite `tts2:speak` — el TTS lee la respuesta en voz alta.
10. La respuesta vuelve al HTML y se muestra en el log.

## Configuración

### Variables de entorno de Python

| Variable | Default | Descripción |
|---|---|---|
| `BACKEND_URL` | `http://localhost:3000` | URL del Node backend |
| `BACKEND_TIMEOUT` | `60` | Segundos de espera para la respuesta de Grim |
| `WHISPER_MODEL` | `base` | Modelo (`tiny`, `base`, `small`, `medium`…) |
| `WHISPER_DEVICE` | `cpu` | `cpu` o `cuda` |
| `WHISPER_COMPUTE_TYPE` | `int8` | `int8`, `float16`, etc. |
| `WHISPER_LANGUAGE` | `es` | Idioma; vacío = autodetección |
| `WHISPER_BEAM_SIZE` | `1` | 1 = rápido; 5 = más preciso y lento |
| `WHISPER_VAD` | `false` | VAD para push-to-talk; normalmente no hace falta |
| `WHISPER_INITIAL_PROMPT` | nombres del stream | Ayuda a reconocer Grim, Snak, Strinova… |
| `VOICE_MAX_AUDIO_MB` | `25` | Tamaño máximo del audio subido |

### Recomendaciones de latencia

- `base` + `int8` + `beam_size=1` + `language=es` es la combinación rápida por defecto.
- Si el micrófono tiene mucho ruido y prefieres precisión, usa `WHISPER_MODEL=small`
  (más lento y con más RAM).
- `WHISPER_VAD=false` evita que frases cortas o suaves se descarten; el audio ya es
  push-to-talk.
- El prompt inicial ayuda con nombres propios del stream.

### Micrófono

La UI incluye un selector de micrófono. La elección se guarda en `localStorage` y se
aplica con `deviceId`. Si el dispositivo guardado ya no existe, vuelve al micrófono
por defecto.

Se piden estas mejoras de audio:

```js
{
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1
}
```

El formato de grabación se elige con `MediaRecorder.isTypeSupported`: webm/opus,
webm, ogg/opus o mp4.

### Requisitos

- Python 3.10+ con venv
- Node.js backend corriendo en :3000
- DeepSeek API key configurada en vtuber-ai
- TTS2 activo para que Grim hable

### Instalar (una sola vez)

```bash
cd modules/triggers/VOz
python -m venv venv
venv\Scripts\activate
pip install -r requirements.txt
```

### Arrancar

**Automático** — al iniciar `node server.js`, el servidor Python VOz arranca solo en `:8000`.
Si el venv no existe o Python no está instalado, falla con un warning. Los logs de Python
se guardan en `logs/voz.log`.

**Manual** (fallback) — `start.bat` dentro de `modules/triggers/VOz/`.

## `processMessage` — parámetro `skipChat`

```js
// Flujo normal (chat + TTS):
vtuber.processMessage('user', 'hola', false)

// Voz privada (solo TTS, sin chat):
vtuber.processMessage('Streamowner', 'pregunta', true, null, true)
//                                                        ^^^^^ skipChat
```

Cuando `skipChat=true`:

- **No** envía mensajes a Kick chat
- **Sí** llama a DeepSeek (genera respuesta)
- **Sí** emite `tts2:speak` (TTS lee la respuesta)
- **Sí** procesa emociones VTS (expresiones faciales)
- **No** loguea en memoria (si `skipLog=true`)

## Troubleshooting

- **No detecta la voz**: revisa el selector de micrófono, el permiso del navegador y que
  la página sea `localhost` o HTTPS (los navegadores bloquean el micrófono en HTTP por IP).
- **La primera palabra se corta**: la página ya pre-calienta el micrófono; si recién
  abriste la página, espera a que diga “Micrófono listo”.
- **Va lento**: baja `WHISPER_MODEL` a `base`/`tiny`, usa `WHISPER_BEAM_SIZE=1` y
  `WHISPER_VAD=false`. La latencia total también incluye DeepSeek + TTS.
- **No responde**: revisa `logs/voz.log`, que el backend Node esté en el puerto 3000 y
  que `/api/vtuber/status` esté conectado.
- **El hotkey no hace nada**: el servidor Python debe estar corriendo en `:8000`; revisa
  la consola de Node al arrancar.
