# Módulo VTuber AI — IA conversacional + VTube Studio (+ iA Vision)

IA conversacional que escucha el chat (comando `!grim`), responde por chat y por voz, y
controla un modelo de VTube Studio (expresiones faciales, hotkeys, parámetros).

## Archivos clave

| Archivo | Contenido |
|---|---|
| `index.js` | Lógica principal, handlers HTTP, integración con el bus |
| `deepseek-client.js` | Cliente DeepSeek API (tool calling, Search/Fetch v2, visión) |
| `characters.json` | Canon versionado de Grim y Mrsnake, con todos sus outfits |
| `characters.js` | Helpers de outfits y apariencia (`getOutfitLabel`, `getOutfitDetail`, etc.) |
| `language.js` | Detección ligera es/en/pt y contexto de idioma por mensaje |
| `text-utils.js` | Limpieza de etiquetas `[]` y normalización de texto |
| `vtube-model.js` | Mapeo de emociones, aliases y extracción de tags |
| `vtube-client.js` | Cliente WebSocket VTube Studio |
| `memory.js` | Memoria SQLite por viewer, perfiles, relaciones, episodios y lore book |
| `topics.js` | Topics de lore (identidad, creador, apariencia, atuendo, capacidades, música) |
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
   **herramientas**: `web_search` y `web_fetch` (Search/Fetch API oficial de DeepSeek, con
   Tavily como respaldo de búsqueda), `get_current_time`, `take_screenshot` (iA Vision),
   `get_running_apps` y, si la memoria está activa, `search_memory`, `remember_memory`,
   `search_lore` y `remember_lore`.
4. Pasa la respuesta por `response-filter.js`. Si detecta un disclaimer de IA/asistente,
   reintenta una vez en personaje.
5. Extrae emociones y controla VTube Studio. Después limpia **todas** las etiquetas
   `[]` antes de guardar, enviar al chat o emitir TTS.
6. Recorta la respuesta con `limitReply()` (`MAX_REPLY_CHARS`) y la envía al chat como
   **bot** (chunks de 400 chars solo si de verdad hace falta). Emite `tts2:speak` (voz `24`,
   Dalia, origen `bot`) solo cuando la respuesta es en español; las respuestas en inglés o
   portugués quedan por ahora solo en chat.

### `processMessage(username, content, skipLog?, extraContext?, skipChat?, skipTts?, initialRole?, options?)`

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
- `skipTts=true` no emite `tts2:speak` (lo usa la conversación proactiva, que lo emite ella misma).
- `extraContext` se añade al system prompt como contexto adicional, antes de las reglas finales.
- `options.freshContext=true` ignora historial, perfil, lore, recuerdos, resúmenes y ánimo
  previos; mantiene personalidad, herramientas, chat/TTS y `skipLog`. Lo usa event-actions
  para el primer mensaje del día.

## Configuración (`vtuber-data.json` + env)

Copia `vtuber-data.example.json` como `vtuber-data.json` y rellena tus claves.

| Variable | Default | Descripción |
|---|---|---|
| `VTUBER_API_KEY` / `DEEPSEEK_API_KEY` | — | Clave de DeepSeek (modelo + Search API) |
| `SEARCH_API_KEY` | — | Opcional. Tavily como respaldo si DeepSeek Search falla |
| `DEEPSEEK_MODEL` | `deepseek-flash` | Modelo de chat. `deepseek-flash` = V4.1-Flash-1017 |
| `VTUBER_TEMPERATURE` | `0.85` | Creatividad |
| `VTUBER_MAX_HISTORY` | `6` | Turnos de historial (usuario + asistente) |
| `VTUBER_MAX_TOKENS` | `240` | Máx. tokens para charla casual; las explicaciones suben a 500 |
| `VTUBER_MAX_REPLY_CHARS` | `320` | Recorte duro de la respuesta casual; las explicaciones suben a 900 |
| `CURRENT_OUTFIT` | `piloto_scifi` | Look actual de Grim (`characters.json`) |
| `CURRENT_SNAK_OUTFIT` | `casual_streamer` | Look actual de Snak (`characters.json`) |
| `LORE_EDITORS` | `["mrsnakevt"]` | Usuarios que pueden editar el lore book sin revisión |
| `ACTIONS_ENABLED` | `true` | Permite las acciones de música con confirmación |
| `ACTION_PERMISSIONS` | `{"play_song":"mod","skip_song":"mod"}` | Rol mínimo por acción (`viewer`/`vip`/`mod`/`streamer`/`owner`) |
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
| `PROACTIVE_CHAT_ENABLED` | `true` | Iniciar conversación en streams activos tras un periodo sin mensajes |
| `PROACTIVE_CHAT_IDLE_MINUTES` | `5` | Minutos desde el último mensaje orgánico antes de proponer un tema |
| `VTS_AUTO_CONNECT` | `true` | Conectar VTS al arrancar |

## Prompt y estilo conversacional

El prompt canónico vive en `prompts/vtuber-system.es.md`. Separa identidad, apariencia,
personalidad, tono, longitud, idioma, memoria/lore y uso de herramientas. La prioridad es
reaccionar al mensaje concreto y al contexto disponible, no repetirlo como una respuesta
de asistente ni forzar una pregunta al final.

El bloque de apariencia es compacto a propósito: rasgos base de Grim y Snak, más
`{grim_outfit}` / `{snak_outfit}`. La ficha completa y el catálogo de outfits viven en
`characters.json`; los topics `appearance` y `outfit` inyectan el detalle solo cuando
preguntan. Grim no debe recitar el canon ni cambiar de outfit a mitad de respuesta.

`index.js` añade un bloque `FINAL_RULES` **al final** del system prompt, después de la
memoria y del contexto adicional. Así las reglas de brevedad, tono y privacidad conservan
peso de recencia. `SYSTEM_PROMPT_BASE` guardado desde el dashboard reemplaza el archivo
hasta restaurar el default. `SYSTEM_PROMPT_CUSTOM` se agrega al prompt base y debe
reservarse para instrucciones temporales, no para duplicar la personalidad.

El mood ahora es **por usuario** y solo se inyecta cuando la intensidad supera `0.5`. Una
sola broma o un solo insulto no cambian el tono de todas las respuestas. La relación
(`nuevo`, `regular`, `veterano`, `mod`, `streamer`, `vip`) se calcula desde
`user_profiles.message_count` y añade una línea corta de trato, no un párrafo.

## Visión

`take_screenshot` hace una segunda llamada multimodal que resume únicamente lo relevante
para la pregunta, en lugar de narrar toda la pantalla. La descripción resultante vuelve al
modelo de chat como contexto de herramienta; Grim redacta la respuesta final con su prompt
de personaje. Si algo no se distingue, debe decirlo en vez de adivinar. La captura no se usa
por curiosidad ni para preguntas que no requieren contexto visual.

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
- Devuelve hasta cinco resultados con título, URL, resumen, sitio, fecha,
  `rerank_score` (0 a 3) y `authority` (0 a 4).
- Timeout de 8 segundos, hasta dos reintentos en `408`, `429` y `5xx`, y caché en memoria
  de cinco minutos para no pagar búsquedas repetidas.
- Filtra por calidad: prioriza `rerank_score >= 1.5` y, si todos quedan por debajo, usa
  los mejores disponibles. Añade `lang:` según el idioma del mensaje y `after:` cuando la
  pregunta es de actualidad.
- La consulta enviada como `ori_question` se limpia antes: sin `username:`, sin tags
  internos y sin el bloque de visión.

`web_fetch` usa `POST https://api.deepseek.com/v1/tools/fetch` para abrir un enlace
concreto y devolver su Markdown. Está limitado a **una página por mensaje**.

Reglas de uso:

- El modelo solo debe buscar cuando la respuesta dependa de datos actuales o verificables
  (noticias, precios, versiones, eventos) o cuando el usuario lo pida explícitamente.
- **Máximo una búsqueda y una página por mensaje.** Si el modelo intenta más, recibe un
  aviso y debe responder con lo que ya tiene.
- No busca para charla casual, opiniones, albures ni preguntas que ya sabe. Para esos
  mensajes `index.js` llama al modelo con `noTools: true` y reduce la latencia.
- Si DeepSeek Search falla o no devuelve resultados y hay `SEARCH_API_KEY`, se usa
  **Tavily** como respaldo.

La visión (`take_screenshot`) usa `deepseek-flash` con `thinking` desactivado y un máximo de
500 tokens de descripción. Las imágenes van solo en mensajes `user`, como exige la API.

El chat también usa `thinking: disabled` para priorizar latencia en vivo. El modelo sigue
siendo `deepseek-flash` (DeepSeek-V4.1-Flash-1017); si algún día se necesita razonamiento
profundo, se puede habilitar por caso sin cambiar el modelo.

## Memoria

- Procedimiento para auditar y limpiar recuerdos de forma segura: [Mantenimiento de la
  memoria social de Grim](../guias/limpiar-memoria-grim.md). La guía exige una auditoría de
  solo lectura y respaldo antes de cualquier borrado selectivo.
- Base de datos: `data/grim-memory.db` (SQLite + WAL).
- Cada mensaje del usuario y cada respuesta del asistente se guardan con el **username del viewer**
  (normalizado a minúsculas para que `Aimikaih` y `aimikaih` compartan historial).
  Así `_getRecentHistory()` recupera ambos roles y la conversación tiene continuidad.
- `MAX_HISTORY_TURNS` controla cuántos turnos (usuario + asistente) se envían al modelo.
- `memory.stats()` cuenta solo usuarios con rol `user`; ya no cuenta a “Grim”.
- Los resúmenes de streams se generan al terminar el stream o cada 20 minutos si hay suficientes
  mensajes pendientes.
- `POST /api/vtuber/memory/clear` borra la memoria global o de un usuario.
- La memoria solo registra los mensajes que pasan por `processMessage`; el chat general de
  todas las plataformas no se guarda automáticamente. Los mensajes de charla proactiva usan
  `skipLog` para no contaminar historiales ni perfiles con texto generado para toda la audiencia.
- La extracción automática de relaciones es deliberadamente básica; también se pueden guardar
  hechos mediante la herramienta `remember_memory`.
- `user_profiles.relationship` se actualiza con el uso: `nuevo` (<10 mensajes), `regular`
  (10-49) y `veterano` (50+). Los roles `mod`, `streamer`, `vip` y `owner` se conservan si
  se asignan manualmente.
- `user_profiles.language` guarda el último idioma detectado solo como desempate. La
  detección real se hace por mensaje (`language.js`): si hay más español que otro idioma,
  gana español; si no hay señal suficiente, se usa la preferencia del perfil.
- **Lore book**: tabla `lore_entries` separada de la memoria personal. Guarda chistes
  internos, apodos y callbacks con `key`, `value`, `category`, `status`, `uses` y
  `last_used_at`. Se inyecta el top 5 relevante (`getRelevantLore`) y el modelo también
  puede consultarlo con `search_lore`.
- `remember_lore` solo guarda automáticamente si quien escribe está en `LORE_EDITORS`;
  el resto queda en `status = 'pending'` para revisión. Una propuesta pendiente nunca
  sobrescribe un lore aprobado.
- Los topics de lore son reglas estáticas con detección por palabras clave y cooldown por
  usuario, no una memoria aprendida. La apariencia y los outfits viven en
  `characters.json`, no en SQLite.
- “Limpiar memoria” borra mensajes, perfiles, relaciones y episodios, pero **no** el lore
  curado. El lore se administra desde el dashboard o con `!lore`.

## Conversación proactiva

- El temporizador solo actúa si la función está habilitada y el backend recibió un evento de
  directo activo de Kick, Twitch o YouTube. Solo los mensajes **orgánicos** del chat
  reinician la espera; los comandos, bots, spam y mensajes filtrados no cuentan.
- Al cumplirse el intervalo intenta buscar un tema reciente. Si la búsqueda falla o no
  devuelve resultados, **igual propone** un tema propio de su día, sus intereses o el lore
  del stream, sin inventar noticias.
- Si la generación falla, reintenta en 60 segundos en lugar de esperar otro ciclo completo.
  Tras un envío exitoso vuelve a esperar el intervalo configurado.
- Recuerda los últimos temas usados para no repetirlos.
- La misma respuesta se envía a todas las plataformas cuyo directo siga activo. El texto se
  mantiene por debajo del máximo de YouTube y se lee por TTS una sola vez.
- El intervalo configurable va de 5 a 1440 minutos; el valor inicial recomendado es 5.

`logger.js` **no se usa en producción**: solo lo utiliza `simulate_test.js`. Las conversaciones
reales viven en SQLite.

## Comandos de chat

| Comando | Descripción | Permiso |
|---|---|---|
| `!grim <pregunta>` | Grim responde con IA (chat + voz) | User |
| `!lore add clave = valor` | Guarda un chiste, apodo o callback | Streamer / mod |
| `!lore del clave` | Borra (soft delete) una entrada | Streamer / mod |
| `!lore list` | Lista las últimas entradas aprobadas | Streamer / mod |

## Acciones con permisos (sin OBS)

La IA **no controla OBS**: no cambia escenas, no guarda clips y no lee escenas. Solo tiene
acciones de música, y siempre pasan por permiso + confirmación de la misma persona.

| Acción | Qué hace | Permiso por defecto |
|---|---|---|
| `play_song` | Busca en YouTube y agrega la canción a la cola (`?query=`) | `mod` |
| `skip_song` | Salta a la siguiente canción | `mod` |

1. El modelo llama la herramienta, pero solo **prepara** la acción; no la ejecuta.
2. Grim responde pidiendo confirmación. La persona confirma con `sí`/`dale`/`confirmo` o
   cancela con `no`/`cancela` (o `!grim sí`).
3. La confirmación caduca a los **90 segundos** y solo vale para quien pidió la acción.
4. Cada intento queda en la tabla `action_audit` con estado `pending`, `done`, `denied`,
   `expired` o `error`.

Roles: `viewer` (0), `vip` (1), `mod` (2), `streamer`/`owner` (3). El rol se resuelve por
badges de Kick (moderador/broadcaster/VIP), por ser el broadcaster y por la relación
guardada del perfil. Se puede desactivar todo con `ACTIONS_ENABLED: false` y ajustar el
mínimo por acción en `ACTION_PERMISSIONS`.

Herramientas de solo lectura: `get_stream_stats` (uptime del bot, plataformas en vivo,
mensajes/usuarios del chat y canción actual) y `get_current_song`. No dependen de OBS.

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
| `/api/vtuber/lore` | GET | Lista el lore book (`?status=approved|pending|all`) |
| `/api/vtuber/lore` | POST | Crear o actualizar lore (`key`, `value`, `category`, `status`) |
| `/api/vtuber/lore/:id` | DELETE | Borrar una entrada de lore |
| `/api/vtuber/stats` | GET | Estadísticas del stream (uptime, chat, canción actual) |
| `/api/vtuber/actions` | GET | Auditoría de acciones + permisos (`?limit=50`) |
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
- Si cambias de outfit, actualízalo en el dashboard (`CURRENT_OUTFIT` /
  `CURRENT_SNAK_OUTFIT`) o en `vtuber-data.json`. La lista válida está en `characters.json`.
- El lore curado no se borra con “Limpiar memoria”; usa el dashboard o `!lore del`.
- Los miniprompts de eventos viven en `modules/triggers/event-actions/event-actions-config.json`
  y en `DEFAULT_MINIPROMPTS`. Evita fórmulas de bienvenida genéricas.
- Al tocar el prompt, reinicia el server o guarda desde el dashboard para recargar la caché.
- Prueba rápida de limpieza de tags, topics, idioma, outfits, lore y memoria:
  `node modules/triggers/vtuber-ai/check.js`.
