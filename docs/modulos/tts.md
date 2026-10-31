# Módulo TTS2 (Trigger de texto a voz)

Reproduce texto a voz en el backend usando **SAPI 5 de Windows** con **voces
locales (Narrator)**. No requiere internet ni permisos de administrador para
el uso diario.

> **Cambio importante (octubre 2026):** las voces online de Edge dejaron de
> funcionar (Microsoft cerró el WebSocket y luego cambió la autenticación a
> `Sec-MS-GEC v2`). El proyecto pasó a **voces locales** instaladas desde los
> MSIX oficiales del wiki del adaptador. Ver [Voces locales](#voces-locales).

## ¿Cómo funciona?
- Encola mensajes por origen (`chat`, `bot`, etc.).
- **Voz por defecto: Sabina** (alias `1`) para cualquier usuario que todavía no
  haya elegido voz con `!voz`/`!<nombre>`.
- Elige una voz por **nombre exacto** dentro de SAPI (`GetDescription() -eq`).
- Elige el dispositivo de audio según el origen (`originOutputs`), priorizando
  CABLE-A / VoiceMeeter.
- Ejecuta un único script PowerShell por mensaje (una sola llamada, aunque haya
  cambios de voz o ritmo en la frase).
- Si una voz falla, **reintenta con una voz local de respaldo** para no perder
  el mensaje.

## Archivos
- `modules/triggers/TTS2/index.js` — lógica del trigger, cola, resolución de voz/salida, parsing.
- `modules/triggers/TTS2/config.json` — alias de voz/salida y ruteo por origen.
- `modules/triggers/TTS2/tts-data.json` — datos persistentes (usuarios, configuración runtime).
- `TTS/` — voces locales descomprimidas (`Dalia`, `Jorge`, `Alvaro`, `Elvira`) y `_service/`.
- `TTS/_service/` — scripts de instalación/auto-reparación de voces.
- `docs/modulos/tts.md` — esta documentación.

## Voces locales

Instaladas desde [Narrator natural voice download links](https://github.com/gexgd0419/NaturalVoiceSAPIAdapter/wiki/Narrator-natural-voice-download-links)
(la "last working version", no la de la Store). Cada `.Msix` se descomprime
como ZIP en su carpeta dentro de `TTS\`; el adaptador las carga indicando esa
carpeta como `NarratorVoicePath`.

| Alias | Voz | Descripción exacta en SAPI | Disponible para |
|---|---|---|---|
| `1` | Sabina | `Microsoft Sabina Desktop - Spanish (Mexico)` | usuarios |
| `2` | Helena | `Microsoft Helena Desktop - Spanish (Spain)` | usuarios |
| `3` | Raul | `Microsoft Raul - Spanish (Mexico)` | usuarios |
| `11` | Jorge | `Microsoft Jorge (Natural) - Spanish (Mexico)` | usuarios |
| `12` | Alvaro | `Microsoft Alvaro (Natural) - Spanish (Spain)` | usuarios |
| `13` | Elvira | `Microsoft Elvira (Natural) - Spanish (Spain)` | usuarios |
| `24` | Dalia | `Microsoft Dalia (Natural) - Spanish (Mexico)` | **solo el bot (Grim)** |

La voz por defecto (usuarios sin alias guardado) es **Sabina** (`defaultVoiceAlias: "1"`).

- **Comando `!voz`** muestra solo Jorge, Alvaro, Elvira, Sabina, Helena y Raul.
- **Dalia** es exclusiva de Grim: no aparece en `!voz`, no se puede asignar con
  `!dalia` y el endpoint `/api/tts/speak-queue` la degrada a Jorge si llega con
  `origin` distinto de `bot`.
- **Sin Ximena local**: no existe versión Narrator; el alias antiguo `23` se
  migró a Jorge.
- El chat **no puede** cambiar la voz del bot: los marcadores de cambio de voz
  se eliminan del texto que viene del chat.

## Cambio de voz dentro de una frase (Grim femenino / masculino)

El bot puede insertar marcadores `|v<alias>|` en el texto; el mismo proceso
PowerShell cambia `$v.Voice` y sigue hablando, sin reiniciar el proceso:

```
eventBus.emit('tts2:speak', { text: 'Soy Grim.|v11|Y ahora soy Jorge.', voice: '24', origin: 'bot' })
```

## Configuración (`config.json`)
```json
{
  "voiceAliases": { "1": 0, "2": 1, "3": 2, "11": 7, "12": 4, "13": 6, "24": 5 },
  "outputAliases": { "live": 0, "bot": 0 },
  "originOutputs": { "chat": "5", "bot": "5" }
}
```

| Campo | Tipo | Descripción |
|---|---|---|
| `voiceAliases` | `{string → number}` | Alias → índice SAPI. Hoy es informativo: la voz se resuelve por **nombre exacto**; el índice solo es respaldo. |
| `outputAliases` | `{string → number}` | Alias → índice de `GetAudioOutputs()`. |
| `originOutputs` | `{string → string\|number}` | Origen → salida. Se resuelve con `resolve()` sobre `outputAliases`. |

## Datos persistentes (`tts-data.json`)
```json
{
  "config": {
    "COMMAND": "!sp",
    "MAX_TEXT_LENGTH": 600,
    "KICKBONKS_URL": "http://192.168.1.127:3030",
    "FORCE_SABINA": false
  },
  "bannedWords": ["..."],
  "userAliases": { "usuario": { "username": "...", "voice": "11", "updatedAt": "..." } }
}
```

- `FORCE_SABINA`: si es `true`, **todo** el TTS usa Sabina.
- `userAliases`: los alias que apunten a voces retiradas (21, 22, 23, 25) se
  migran automáticamente al arrancar a la voz local equivalente.

## API (resumen)
| Método | Ruta | Params/Body | Notas |
|---|---|---|---|
| `GET` | `/api/tts/config` | — | Incluye `voiceAliases`, `VOICE_NAMES`, `chatVoiceAliases`, `defaultVoiceAlias`, `botOnlyAliases`. |
| `GET` | `/api/tts/status` | — | Estado, cola, speaking. |
| `GET` | `/api/tts/health` | — | **Nuevo.** Comprueba las voces configuradas por nombre exacto sin reproducir audio. |
| `POST` | `/api/tts/speak` (`/speak-now`) | `text, voice?, output?, origin?` | Habla ahora (no encola). |
| `POST` | `/api/tts/queue` (`/speak-queue`) | `text, voice?, output?, origin?` | Encola. Dalia (`24`) solo si `origin: "bot"`. |
| `GET` | `/api/tts/queue` | — | Lista cola. |
| `DELETE` | `/api/tts/queue` | — | Limpia cola. |
| `GET` | `/api/tts/voices` | — | Enumera voces SAPI. |
| `GET` | `/api/tts/outputs` | — | Enumera salidas de audio SAPI. |
| `GET` | `/api/tts/users` (`/user-aliases`) | — | Lista `userAliases`. |
| `POST` | `/api/tts/user-alias/delete` | `username` | Elimina alias. |
| `POST` | `/api/tts/toggle` | `active` | Activa/desactiva el TTS. |

## Instalación / reparación de voces (`TTS/_service/`)

| Script | Admin | Qué hace |
|---|---|---|
| `ensure-tts-voices.ps1` | No | Verifica la carpeta de identidad del adaptador, apunta `NarratorVoicePath` a `TTS\`, desactiva Edge y comprueba que las 4 voces aparecen. Es lo que corre al iniciar sesión. |
| `ensure-tts-voices.vbs` | No | Lanza el anterior sin ventana (para el arranque). |
| `register-autostart.ps1` | No | Registra/quita (`-Remove`) el arranque en `HKCU\...\Run`. |
| `install-voice-tokens.ps1` | Sí | **Respaldo**: registra los tokens SAPI en HKLM si las voces desapareciesen. `-Remove` los borra. |

### Por qué no hace falta admin
El adaptador lee las voces locales de `HKCU\Software\NaturalVoiceSAPIAdapter\Enumerator`
(`NarratorVoicePath`) y de la carpeta de identidad
`%LOCALAPPDATA%\Microsoft\Speech_OneCore`. Ambos se pueden crear y modificar
con el usuario normal.

### Trampas conocidas
- **El antivirus bloquea HKLM**: con "Protección contra alteraciones" activa,
  crear claves bajo `HKLM\SOFTWARE\Microsoft\Speech\Voices\Tokens` con
  `Set-ItemProperty`/`New-Item` devuelve *Acceso denegado* incluso como admin.
  La solución es escribir un `.reg` y usar `reg.exe import`.
- **Tokens duplican voces**: si además de `NarratorVoicePath` hay tokens en
  HKLM, cada voz aparece dos veces. El modo normal es solo el adaptador; los
  tokens son respaldo y se quitan con `install-voice-tokens.ps1 -Remove`.
- **`tts-data.json` con BOM**: si un editor/PowerShell lo guarda con BOM, el
  backend fallaba al leerlo. Ya está corregido (se ignora el BOM).

## Voces online (histórico, deshabilitadas)
En octubre de 2026 las voces Edge dejaron de responder (`Invalid HTTP status`)
porque Microsoft exige `Sec-MS-GEC v2`; los commits posteriores del adaptador
tampoco lo resolvieron de forma estable. Se desactivaron con
`NoEdgeVoices = 1`. Si el mantenedor publica una versión que las restaure,
basta poner `NoEdgeVoices = 0` y añadir de nuevo sus alias.
