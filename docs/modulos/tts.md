# Módulo TTS2 (Trigger de texto a voz)

Este módulo permite reproducir texto a voz en el backend usando **SAPI 5.4** a través de PowerShell, con soporte para las voces neuronales de NaturalVoiceSAPIAdapter.

## ¿Cómo funciona?
- Encola mensajes por origen (`chat`, `bot`, etc.).
- Para cada mensaje, elige un dispositivo de audio SAPI (`AudioOutput`) según origen (`originOutputs`).
- Ejecuta un script PowerShell que instancia `SAPI.SpVoice`, selecciona la voz (por **nombre** para mayor robustez) y reproduce el texto.
- Reutiliza un sistema de cola para no solapar voces.

## Archivos
- `modules/triggers/TTS2/index.js` — lógica del trigger, cola, resolución de voz/salida, parsing.
- `modules/triggers/TTS2/config.json` — mapeos de voz/salida y ruteo por origen.
- `modules/triggers/TTS2/tts-data.json` — datos persistentes (usuarios, estado, configuración runtime).
- `docs/modulos/tts.md` — esta documentación.
- `docs/referencias/tts-standalone.md` — referencia del servidor TTS independiente.

## Configuración (`config.json`)
```json
{
  "voiceAliases": {
    "1": 0,
    "3": 1,
    "21": 20,
    "22": 21,
    "23": 22,
    "24": 23,
    "25": 24
  },
  "outputAliases": {
    "live": 0,
    "bot": 1
  },
  "originOutputs": {
    "chat": "5",
    "bot": "5"
  }
}
```

| Campo | Tipo | Descripción |
|---|---|---|
| `voiceAliases` | `{string → number}` | Alias → índice SAPI (mapeo informativo; el backend resuelve por **nombre de voz** ahora). |
| `outputAliases` | `{string → number}` | Alias → índice de `GetAudioOutputs()` (dispositivos físicos/Voicemeeter). |
| `originOutputs` | `{string → string\|number}` | Origen → alias o índice de salida. Si es `"5"`, se traduce vía `outputAliases`? Se resuelve con `resolve()` sobre `outputAliases`. |

## Datos persistentes (`tts-data.json`)
```json
{
  "config": {
    "COMMAND": "!sp",
    "MAX_TEXT_LENGTH": 600,
    "KICKBONKS_URL": "http://192.168.1.127:3030",
    "FORCE_SABINA": false
  },
  "bannedWords": [...],
  "userAliases": { "usuario": { "username": "...", "voice": "25", "updatedAt": "..." } }
}
```

| Campo | Tipo | Descripción |
|---|---|---|
| `FORCE_SABINA` | `boolean` | Si es `true`, **fuerza que todo el TTS** use la voz Sabina (alias `1`). Tras la reparación de las 7 voces, debe estar en `false`. |
| `userAliases` | `{user → {voice: "21"..}}` | Usuario → alias de voz preferido. |

## Voces disponibles (NaturalVoiceSAPIAdapter)
| Alias | Voz | Índice SAPI (actual) |
|---|---|---|
| `"1"` | Sabina (México) | 0 |
| `"3"` | Raul (México) | 1 |
| `"21"` | Alvaro (España) | 20 |
| `"22"` | Elvira (España) | 21 |
| `"23"` | Ximena (Colombia) | 22 |
| `"24"` | Dalia (México) | 23 |
| `"25"` | Jorge (México) | 24 |

**Nota:** Desde la corrección de 2026-10-14, la selección se hace por **nombre** en el propio script PowerShell (`GetDescription() -like "*Nombre*"`), por lo que el índice exacto es menos crítico. Si el orden de voces cambia tras actualizaciones futuras, el backend aún encontrará la voz correcta.

## API (resumen)
| Método | Ruta | Params/Body | Notas |
|---|---|---|---|
| `GET` | `/api/tts/config` | — | Devuelve `voiceAliases`, `outputAliases`, `originOutputs`. |
| `GET` | `/api/tts/status` | — | Estado, cola, speaking. |
| `POST` | `/api/tts/speak` | `text, voice?, output?, origin?` | Habla **ahora** (no encola). |
| `POST` | `/api/tts/queue` | `text, voice?, output?, origin?` | Encola mensaje. |
| `GET` | `/api/tts/queue` | — | Lista cola. |
| `POST` | `/api/tts/clear` | — | Limpia cola. |
| `GET` | `/api/tts/voices` | — | Enumera voces SAPI (usado para UI). |
| `GET` | `/api/tts/users` | — | Lista `userAliases`. |
| `POST` | `/api/tts/users` | `username, voice` | Asigna voz a usuario. |
| `DELETE` | `/api/tts/users/:name` | — | Elimina alias. |
| `POST` | `/api/tts/command/set` | `COMMAND` | Cambia comando `!sp`. |
| `POST` | `/api/tts/force-sabina` | `value` | Activa/desactiva `FORCE_SABINA`. |

## Frontend
`public/index.html` muestra las voces disponibles (labels) y permite editar `voiceAliases` en JSON, además de activar/desactivar `FORCE_SABINA`.

## Root-cause y fix aplicado (octubre 2026)
Dos causas simultáneas tras pasar a Windows 11 26H2 + cambio global de Edge TTS:
1. **Desregistro del adapter** → SAPI solo veía 2 voces. Corregido re-registrando (`regsvr32`) + exponiendo Raul.
2. **Edge WebSocket cambió de host** → voces online devolvían `Invalid HTTP status` (403). Solucionado **parcheando el DLL** para apuntar a `api.msedgeservices.com/tts/cognitiveservices/websocket/v1` manteniendo `Ocp-Apim-Subscription-Key` y `Sec-MS-GEC-Version=1-142.0.3595.94` (workaround de edge-tts). El **backend resuelve por nombre** (robusto). El **lab** `tools/tts-voice-lab` permite reproducir el fix de forma automatizada.

Para restablecer el sistema tras cualquier ruptura futura, ejecutar: `tools/tts-voice-lab/repair/00-Setup-All.ps1`. Luego validar con `tools/tts-voice-lab/tests/02-Test-Voices.ps1 -Play`.