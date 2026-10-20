# TTS Standalone — Referencia

Servidor Node independiente para probar el TTS sin el resto del backend (chat, triggers, eventos). Usa el mismo mecanismo SAPI/PowerShell.

## Archivos
- `modules/triggers/TTS2/server.js` — servidor HTTP + endpoints.
- `modules/triggers/TTS2/config.json` — configuración compartida con el módulo.
- `modules/triggers/TTS2/tts-data.json` — persistencia (opcionalmente compartida).

## Puesta en marcha
```bash
node modules/triggers/TTS2/server.js
# escucha por defecto en 8787 (según implementación actual)
```

## Endpoints
| Método | Ruta | Body/Query | Respuesta |
|---|---|---|---|
| `GET` | `/` | — | UI básica de prueba (si existe). |
| `GET` | `/api/config` | — | `{voiceAliases, outputAliases, originOutputs}` |
| `GET` | `/api/voices` | — | Listado de voces SAPI. |
| `POST` | `/api/speak` | `{text, voice?, output?}` | Reproduce texto. `voice` puede ser alias (`"1"`...) o índice; `output` alias/índice. |
| `GET`/`POST` | `/api/status` | — | Estado. |

## Configuración
Usa los mismos archivos que el módulo (`config.json`, `tts-data.json`). Tras aplicar el fix (índices + `FORCE_SABINA=false`), el standalone también funciona con las 7 voces.

## Pruebas rápidas
```bash
curl -X POST http://localhost:8787/api/speak -H "Content-Type: application/json" -d '{"text":"Prueba con Sabina", "voice":"1"}'
curl -X POST http://localhost:8787/api/speak -H "Content-Type: application/json" -d '{"text":"Prueba con Alvaro", "voice":"21"}'
```

## Notas
- `server.js` usa PowerShell con `SAPI.SpVoice`. No tiene el refactor de resolución por nombre que tiene `index.js`, pero lee `config.json` actualizado (índices correctos) y, con el DLL parcheado, funciona.
- Para máxima robustez, se recomienda usar el módulo principal (`index.js`).