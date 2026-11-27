# Módulo Event Actions — Primer mensaje + miniprompts

Intercepta eventos de Kick y los **canaliza hacia la VTuber AI** con contexto adicional.
Detecta cuándo un usuario escribe por primera vez y reacciona a los eventos del canal con
"miniprompts" configurables desde el dashboard.

## Archivos clave

| Archivo | Contenido |
|---|---|
| `index.js` | Lógica principal, handlers HTTP, integración con el bus |
| `kicks-agg.js` | Agrupador anti-spam de KICKS por usuario (ventana + umbral + cooldown) |
| `chatters.json` | Usuarios que ya han escrito (se crea automáticamente) |
| `event-actions-config.json` | Miniprompts + `enabled` + `settings` (se crea automáticamente) |

## Funcionamiento

Escucha eventos del bus y llama a `vtuber-ai.processMessage()` con contexto:

| Evento | Acción |
|---|---|
| `chat.message.sent` | Si es el **primer mensaje** del usuario, lo envía a la IA con el miniprompt `channel.chatter.first` y **contexto limpio** (sin historial ni ánimo previo) para que no responda con groserías. Si parece promoción/bot, alerta a `@MrsnakeVT`. |
| `channel.followed` | Envía el miniprompt de nuevo seguidor |
| `channel.subscription.new` | Miniprompt de nueva suscripción |
| `channel.subscription.renewal` | Miniprompt de renovación |
| `channel.subscription.gifts` | Miniprompt de subs regaladas |
| `channel.reward.redemption.updated` | Miniprompt con `{reward_title}` |
| `livestream.metadata.updated` | Miniprompt con `{title}` |
| `kicks.gifted` | Miniprompt de KICKS regalados |

### Detección de primer mensaje

- Los usuarios se guardan en `chatters.json` (persistencia entre reinicios).
- Si el primer mensaje empieza con `!grim` → se agrega a chatters pero **NO** se llama a
  la IA (lo maneja `vtuber-ai` directamente), evitando doble respuesta.
- Ignora bots conocidos: `botrix`, `GrimVTbot`, `mersnakevt` (case insensitive).
- La respuesta usa `freshContext: true`: la IA conserva su personalidad, pero **no ve**
  historial, perfil, lore, recuerdos ni estado de ánimo previos de ese usuario. El
  miniprompt pide un tono amable, sin confianzas asumidas ni sarcasmo hiriente, para que
  una charla anterior no provoque una respuesta grosera.

### Detección de bots de promoción

Analiza el primer mensaje contra keywords (URLs, "compra", "venta", "descuento", "visita
mi"...). Si detecta promoción, envía al chat:
`@MrsnakeVT ponte a chambear hay un bot haciendo promoción en chat: @user: "mensaje"`.

### Miniprompts configurables

Variables disponibles por evento:
- `{username}` — todos los eventos
- `{reward_title}` — solo `channel.reward.redemption.updated`
- `{title}` — solo `livestream.metadata.updated`
- `{amount}` y `{count}` — solo `kicks.gifted` (total de KICKS y número de aportes agrupados)

### Anti-spam de KICKS (`kicks.gifted`)

Los KICKS/bits no se contestan uno por uno: `kicks-agg.js` los agrupa por usuario y la IA
responde **una sola vez** por ráfaga. Configurable desde el dashboard (fila "Anti-spam KICKS"):

| Setting | Default | Efecto |
|---|---|---|
| `kicksAggWindowMs` | `5000` | Ventana fija que agrupa los aportes del mismo usuario desde el primero |
| `kicksMinAmount` | `5` | Aportes por debajo de este monto se ignoran (el spam de 1 bit no entra) |
| `kicksCooldownMs` | `60000` | Tiempo mínimo entre respuestas de la IA para el mismo usuario |

El botón **"Reiniciar Chatters"** del dashboard borra `chatters.json` en caliente.

## Endpoints HTTP

| Ruta | Método | Descripción |
|---|---|---|
| `/api/event-actions/config` | GET | Obtener miniprompts + contador de chatters |
| `/api/event-actions/config` | POST | Guardar miniprompts |
| `/api/event-actions/toggle` | POST | Activar/desactivar módulo |
| `/api/event-actions/exceptions` | GET | Listar excepciones (usuarios ignorados) |
| `/api/event-actions/exceptions` | POST | Añadir excepción |
| `/api/event-actions/exceptions/remove` | POST | Eliminar excepción |
| `/api/event-actions/reset-chatters` | POST | Reiniciar lista de chatters |

## Eventos del bus

**Escucha:** `chat.message.sent`, `channel.followed`, `channel.subscription.new`,
`channel.subscription.renewal`, `channel.subscription.gifts`,
`channel.reward.redemption.updated`, `livestream.metadata.updated`, `kicks.gifted`.

**No emite** al bus; hace broadcast SSE con `_source: 'event-actions'` y tipos
`event-actions:status` / `event-actions:reset`.

## Exports

`handleGetConfig`, `handleSaveConfig`, `handleResetChatters`, `handleToggle`,
`handleGetExceptions`, `handleAddException`, `handleRemoveException`.
