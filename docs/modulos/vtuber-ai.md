# Módulo VTuber AI — IA conversacional + VTube Studio (+ iA Vision)

IA conversacional que escucha el chat (comando `!grim`), responde por chat y por voz, y
controla un modelo de VTube Studio (expresiones faciales, hotkeys, parámetros).

## Archivos clave

| Archivo | Contenido |
|---|---|
| `index.js` | Lógica principal, handlers HTTP, integración con el bus |
| `deepseek-client.js` | Cliente DeepSeek API (tool calling, web_search, visión) |
| `text-utils.js` | Limpieza de etiquetas `[]` y normalización de texto |
| `vtube-model.js` | Mapeo de emociones, aliases y extracción de tags |
| `vtube-client.js` | Cliente WebSocket VTube Studio |
| `memory.js` | Memoria SQLite por viewer, perfiles, relaciones y episodios |
| `topics.js` | Topics de lore (identidad, creador, apariencia, capacidades, música) |
| `mood.js` | Estado de ánimo dinámico |
| `response-filter.js` | Detección de respuestas fuera de personaje |
| `chat-filter.js` | Filtro de mensajes, usuarios baneados y rate limit |
| `config.js` | Carga el system prompt desde archivo |
| `prompts/vtuber-system.es.md` | Prompt canónico del personaje |
| `vtuber-data.json` | API keys + configuración persistente (no commitear) |
| `vtuber-data.example.json` | Plantilla sin claves (commitear) |
| `model_dict.json` | Diccionario de parámetros/modelos |
| `logger.js` | Logging JSONL usado solo por `simulate_test.js` |
| `simulate_test.js` | Simulador de consola para probar IA + VTS |

## Funcionamiento

1. Escucha `chat.message.sent`, filtra por el comando (por defecto `!grim`).
2. Construye el contexto: prompt canónico + historial por usuario (si la memoria está
   activa) + perfil/knowledge/episodios.
3. Llama a DeepSeek (`deepseek-flash`, hoy servido por **DeepSeek-V4.1-Flash-1017**) con
   **herramientas**: `web_search` (Search API oficial de DeepSeek, con Tavily como respaldo),
   `get_current_time`, `take_screenshot` (iA Vision), `get_running_apps` y, si la memoria
   está activa, `search_memory` y `remember_memory`.
4. Pasa la respuesta por `response-filter.js`. Si detecta un disclaimer de IA/asistente,
   reintenta una vez en personaje.
5. Extrae emociones y controla VTube Studio. Después limpia **todas** las etiquetas
   `[]` antes de guardar, enviar al chat o emitir TTS.
6. Envía la respuesta al chat como **bot** (chunks de 400 chars) y emite
   `tts2:speak` (voz `24`, Dalia, origen `bot`).

### `processMessage(username, content, skipLog?, extraContext?, skipChat?)`

Función programática exportada para que **otros módulos** (p. ej. event-actions, voice-chat) envíen
mensajes directos a la IA sin pasar por `!grim`:

```js
const vtuber = require('./modules/triggers/vtuber-ai')
vtuber.processMessage(usuario, 'texto o contexto', true)

// Modo voz privada (sin envío a chat, solo TTS):
vtuber.processMessage('Streamowner', 'pregunta', true, null, true)
```

- Completa: memoria, herramientas, emoción, respuesta en chat + voz.
- `skipLog=true` evita guardar en SQLite (útil para miniprompts internos sin ensuciar el historial).
- `skipChat=true` no envía a Kick chat; sí emite TTS y procesa emociones VTS.
- `extraContext` se añade al system prompt como contexto adicional.

## Configuración (`vtuber-data.json` + env)

Copia `vtuber-data.example.json` como `vtuber-data.json` y rellena tus claves.

| Variable | Default | Descripción |
|---|---|---|
| `VTUBER_API_KEY` / `DEEPSEEK_API_KEY` | — | Clave de DeepSeek (modelo + Search API) |
| `SEARCH_API_KEY` | — | Opcional. Tavily como respaldo si DeepSeek Search falla |
| `DEEPSEEK_MODEL` | `deepseek-flash` | Modelo de chat. `deepseek-flash` = V4.1-Flash-1017 |
| `VTUBER_TEMPERATURE` | `0.9` | Creatividad |
| `VTUBER_MAX_HISTORY` | `8` | Turnos de historial (usuario + asistente) |
| `VTUBER_MAX_TOKENS` | `300` | Máx. tokens |
| `VTUBER_NAME` | `Grim` | Nombre |
| `VTUBER_COMMAND` | `!grim` | Comando del chat |
| `VTS_HOST` (en config) | `192.168.1.127:8002` | Host de VTube Studio |

### Prompt del personaje

El prompt canónico vive en `prompts/vtuber-system.es.md`. `SYSTEM_PROMPT_BASE` debe quedar en
`null` para usar el archivo. Si se guarda un valor desde el dashboard, ese valor **reemplaza**
al archivo hasta que se pulse “Restaurar default”. `SYSTEM_PROMPT_CUSTOM` es solo para
instrucciones temporales; no repitas ahí la personalidad.

### Flags

| Flag | Default | Descripción |
|---|---|---|
| `MEMORY_ENABLED` | `true` | Historial, perfiles, knowledge y episodios |
| `MOOD_ENABLED` | `true` | Estado de ánimo dinámico |
| `TOPICS_ENABLED` | `true` | Topics de lore |
| `RESPONSE_FILTER_ENABLED` | `true` | Reintento si la respuesta rompe el personaje |
| `VTS_AUTO_CONNECT` | `true` | Conectar VTS al arrancar |

## Etiquetas de emoción y limpieza

`VTS_PROMPT` pide **máximo una** etiqueta por respuesta, solo al inicio o al final y solo de la
lista de `model_dict.json`.

La limpieza es independiente de que VTube Studio esté conectado:

- `text-utils.js` elimina tags conocidos y desconocidos de una o varias palabras:
  `[joy]`, `[T_lengua]`, `[sarcasmo]`, `[risa nerviosa]`, etc.
- `vtube-model.js` resuelve aliases (`t_lengua` → `lengua`, `happy` → `joy`) y registra en
  consola los tags desconocidos.
- Si la respuesta queda vacía o fuera de personaje, `index.js` reintenta una vez en personaje.
- El texto de las respuestas guardado en SQLite es el texto limpio, sin etiquetas.
- Al leer historial viejo, `memory.js` limpia las etiquetas de las respuestas del asistente.

## Búsqueda en internet

`web_search` usa primero la **Search API oficial de DeepSeek**:

- Endpoint: `POST https://api.deepseek.com/v1/tools/search`
- Autenticación: la misma `DEEPSEEK_API_KEY`
- Devuelve título, URL, resumen y fecha de hasta cinco resultados.

Reglas de uso:

- El modelo solo debe buscar cuando la respuesta dependa de datos actuales o verificables
  (noticias, precios, versiones, eventos) o cuando el usuario lo pida explícitamente.
- **Máximo una búsqueda por mensaje.** Si el modelo intenta una segunda, recibe un aviso y
  debe responder con lo que ya tiene.
- No busca para charla casual, opiniones, albures ni preguntas que ya sabe.
- Si DeepSeek Search falla o no devuelve resultados y hay `SEARCH_API_KEY`, se usa
  **Tavily** como respaldo.

La visión (`take_screenshot`) usa `deepseek-flash` con `thinking` desactivado y un máximo de
500 tokens de descripción. Las imágenes van solo en mensajes `user`, como exige la API.

El chat también usa `thinking: disabled` para priorizar latencia en vivo. El modelo sigue
siendo `deepseek-flash` (DeepSeek-V4.1-Flash-1017); si algún día se necesita razonamiento
profundo, se puede habilitar por caso sin cambiar el modelo.

## Memoria

- Base de datos: `data/grim-memory.db` (SQLite + WAL).
- Cada mensaje del usuario y cada respuesta del asistente se guardan con el **username del viewer**
  (normalizado a minúsculas para que `Aimikaih` y `aimikaih` compartan historial).
  Así `_getRecentHistory()` recupera ambos roles y la conversación tiene continuidad.
- `MAX_HISTORY_TURNS` controla cuántos turnos (usuario + asistente) se envían al modelo.
- `memory.stats()` cuenta solo usuarios con rol `user`; ya no cuenta a “Grim”.
- Los resúmenes de streams se generan al terminar el stream o cada 20 minutos si hay suficientes
  mensajes pendientes.
- `POST /api/vtuber/memory/clear` borra la memoria global o de un usuario.

`logger.js` **no se usa en producción**: solo lo utiliza `simulate_test.js`. Las conversaciones
reales viven en SQLite.

## Comandos de chat

| Comando | Descripción | Permiso |
|---|---|---|
| `!grim <pregunta>` | Grim responde con IA (chat + voz) | User |

## Endpoints HTTP

| Ruta | Método | Descripción |
|---|---|---|
| `/api/vtuber/status` | GET | Estado |
| `/api/vtuber/config` | GET | Config actual |
| `/api/vtuber/config` | POST | Guardar API key/config |
| `/api/vtuber/test` | POST | Probar respuesta (la envía al chat y al TTS) |
| `/api/vtuber/memory/clear` | POST | Limpiar memoria |
| `/api/vtuber/memory/stats` | GET | Estadísticas de memoria |
| `/api/vtuber/mood` | GET | Estado de ánimo actual |
| `/api/vtuber/vts/connect` | POST | Conectar VTube Studio |
| `/api/vtuber/vts/disconnect` | POST | Desconectar |
| `/api/vtuber/vts/status` | GET | Estado VTS |
| `/api/vtuber/vts/expression` | POST | Activar expresión facial |
| `/api/vtuber/vts/hotkey` | POST | Ejecutar hotkey |
| `/api/vtuber/vts/params` | GET | Lista parámetros del modelo |
| `/api/vtuber/vts/param` | POST | Inyectar valor a un parámetro |

## Eventos del bus

**Emite:**
- `tts2:speak` `{ text, voice: '24', origin: 'bot' }` — para que TTS lea la respuesta

**Escucha:**
- `chat.message.sent` (`onChatMessage`) — para `!grim`
- `livestream.status.updated` — para generar episodios al terminar el stream

## iA Vision (librería interna)

⚠️ **`modules/triggers/iA Vision/` NO es un módulo independiente**: no tiene router ni
endpoints ni escucha el bus. Es una **librería** consumida exclusivamente por
`deepseek-client.js` como la herramienta `take_screenshot` del bot.

- `capture()` — ejecuta `capture.ps1` (captura la pantalla primaria con PowerShell) y
  devuelve la ruta del JPEG en `os.tmpdir()/ia-see-shot.jpg`.
- `analyze(apiKey, prompt)` — captura la pantalla, la codifica en base64 y la envía a
  DeepSeek (`deepseek-flash`, visión nativa de V4.1-Flash) para obtener una descripción en texto.

Se dispara **indirectamente** cuando el chat le pide al bot "mirar la pantalla" (vía la
herramienta `take_screenshot`).

## Notas de mantenimiento

- Si cambias el nombre del modelo en VTube Studio, actualiza `VTS_MODEL_NAME` y
  `model_dict.json`. La limpieza de tags sigue funcionando aunque VTS esté desconectado.
- Los miniprompts de eventos viven en `modules/triggers/event-actions/event-actions-config.json`
  y en `DEFAULT_MINIPROMPTS`. Evita fórmulas de bienvenida genéricas.
- Al tocar el prompt, reinicia el server o guarda desde el dashboard para recargar la caché.
- Prueba rápida de limpieza de tags, topics y memoria: `node modules/triggers/vtuber-ai/check.js`.
