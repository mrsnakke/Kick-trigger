# GACHA — Eventos de temporada (`!calabaza`, Navidad, ...)

Sistema genérico de **eventos con recompensa única por usuario y ventana de tiempo**.
Está pensado para no tocar código en cada temporada: todo se configura desde el
dashboard (Gacha → **Eventos**) y vive en un JSON.

Ejemplo de uso: `!calabaza` (Halloween 2026) regala 50 llaves entre el 31/10 y el 02/11.

## Estructura

```
GACHA/
├── GachaWish/seasonal_events.json   # Config de eventos (editable a mano si hace falta)
├── modules/events/seasonal.js       # Helpers: estado, validación, mensajes
├── modules/events/commands.js       # handleSeasonalEvent() + pre-check del chat
├── modules/data/store.js            # Carga/guarda state.seasonalEvents
├── routes/admin.js                  # GET/PUT /admin/seasonal-events
└── index.js                         # GET /api/commands incluye los eventos
```

## Modelo de datos

```json
{
  "events": [
    {
      "id": "halloween_2026",
      "enabled": true,
      "command": "calabaza",
      "aliases": ["halloween"],
      "name": "Pacto de Halloween",
      "emoji": "🎃",
      "keys": 50,
      "startAt": "2026-10-31T00:00",
      "hours": 48,
      "messages": {
        "claimed": "{emoji} @{user} firmó el pacto de {name} y recibió {keys} 🔑.",
        "already": "{emoji} @{user} ya reclamaste tu ofrenda.",
        "notStarted": "{emoji} El portal de {name} aún no se abrió.",
        "ended": "{emoji} El portal de {name} se cerró.",
        "disabled": "⛔ El evento {name} está desactivado."
      }
    }
  ]
}
```

| Campo | Descripción |
|---|---|
| `id` | Identificador del evento. **Es la clave del reclamo**: si lo cambiás, los usuarios pueden volver a reclamar. |
| `enabled` | Interruptor rápido. `false` responde con `disabled`. |
| `command` | Comando sin `!` (se normaliza a minúsculas). |
| `aliases` | Lista de comandos alternativos sin `!`. |
| `name` / `emoji` | Se usan en los mensajes (`{name}`, `{emoji}`) y en el dashboard. |
| `keys` | Llaves que se entregan (1–100000). |
| `startAt` | Inicio en **hora local del servidor**, formato `YYYY-MM-DDTHH:mm`. |
| `hours` | Duración en horas. El fin **no se guarda**: se calcula como `startAt + hours`. |
| `messages` | Plantillas por caso. Variables: `{user}`, `{keys}`, `{name}`, `{emoji}`, `{end}`. |

## Estado de un evento

`seasonal.getStatus(ev)` devuelve:

| Estado | Cuándo | Respuesta al comando |
|---|---|---|
| `disabled` | `enabled === false` | mensaje `disabled` |
| `scheduled` | ahora < `startAt` | mensaje `notStarted` |
| `active` | `startAt` ≤ ahora < fin | otorga la recompensa (o `already`) |
| `ended` | ahora ≥ fin | mensaje `ended` |
| `invalid` | `startAt` no parseable | aviso al usuario |

## Flujo de un reclamo

En `modules/events/commands.js` el listener de `chat.message.sent` ejecuta, **antes**
del `switch` de comandos:

```js
const seasonalEvent = seasonal.findEvent(store.state.seasonalEvents.events, cmd)
if (seasonalEvent) {
  await handleSeasonalEvent(seasonalEvent, userId, userName)
  return
}
```

`handleSeasonalEvent()`:

1. Evalúa el estado y responde si no está activo.
2. Lee el reclamo persistente: `u.eventClaims[ev.id]` (dentro del inventario del usuario).
3. Si no existe, **marca el reclamo antes del `await`** para que dos mensajes
   duplicados no den llaves dos veces.
4. Llama a `inventory.addKeys()`, que persiste llaves **y** reclamo en
   `GachaWish/user_inventory.json`.
5. Si `addKeys` falla, revierte el reclamo y avisa.

Así el reclamo **sobrevive reinicios** (a diferencia de `!daily`, que usa un `Set` en
memoria) y las llaves quedan para siempre.

## Dashboard

**Gacha → Eventos** (`public/index.html`, subtab `admin-events`):

- Lista de eventos con su estado (`Activo`, `Programado`, `Finalizado`, `Desactivado`).
- Edición en línea: ID, comando, alias (separados por coma), nombre, emoji, llaves,
  inicio (`datetime-local`, hora local) y horas de validez.
- Checkbox **Habilitado** y botón **Eliminar** por evento.
- Textos de los 5 mensajes con sus variables.
- **+ Nuevo evento** crea un borrador (id `evento_<timestamp>`); **💾 Guardar** valida
  y persiste. Nada se aplica hasta guardar.

## Endpoints

| Ruta | Método | Descripción |
|---|---|---|
| `/gacha/admin/seasonal-events` | GET | `{ events (con status/endAt), defaults, statusLabels }` |
| `/gacha/admin/seasonal-events` | PUT | `{ events: [...] }` → valida, normaliza y guarda |
| `/gacha/api/commands` | GET | Incluye un comando por evento con su estado actual |

## Cómo crear la próxima temporada (ej: Navidad)

1. Ir a **Gacha → Eventos → + Nuevo evento**.
2. Completar:
   - `id`: `navidad_2026` (nuevo, no reutilizar `halloween_2026`).
   - `command`: `navidad` · `aliases`: `regalos, papa`
   - `name`: `Regalos de Navidad` · `emoji`: `🎄`
   - `keys`: `50`
   - `startAt`: `2026-12-24T00:00` · `hours`: `48`
3. Ajustar los mensajes con temática navideña.
4. **💾 Guardar** y probar en el chat con `!navidad`.

> Si querés **deshabilitar** un evento sin borrarlo (para reutilizarlo el año que
> viene con otro `id`), desmarcá *Habilitado* y guardá. El evento sigue listado con
> estado *Desactivado* y el comando responde con el mensaje `disabled`.

Para **reactivar** los mismos reclamos de un año anterior no se debe reutilizar el
`id`: los usuarios ya tienen `eventClaims[<id>]` y no podrían reclamar de nuevo.

## Validaciones

`seasonal.validateEvents()` (usada por el PUT) rechaza:

- Lista que no sea array, eventos no-objeto.
- `id` con caracteres inválidos o duplicados.
- Comandos/alias inválidos (`[a-z0-9_-]{2,32}`) o duplicados entre eventos.
- `keys` no entero o fuera de 1–100000.
- `hours` ≤ 0 o > 8760.
- `startAt` no parseable.

Los mensajes vacíos se reemplazan por los valores por defecto (`DEFAULT_MESSAGES`).

## Pruebas manuales

1. `node server.js`, escribir `!calabaza` dentro de la ventana → recibe 50 llaves.
2. Repetir → mensaje `already`.
3. Reiniciar el backend y repetir → sigue dando `already`.
4. Cambiar `startAt` en el dashboard a una fecha pasada y `hours` corto → `ended`.
5. Cambiar a fecha futura → `notStarted`.
6. Desmarcar *Habilitado* → `disabled`.
