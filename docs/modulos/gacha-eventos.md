# GACHA — Eventos de temporada (`!navidad`, ...)

Sistema genérico de **eventos con recompensa única por usuario y ventana de tiempo**.
Está pensado para no tocar código en cada temporada: todo se configura desde el
dashboard (Gacha → **Eventos**) y vive en un JSON.

Ejemplo de uso: `!navidad` (Navidad 2026) regala 50 llaves entre el 23/12 y el 26/12.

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
      "id": "navidad_2026",
      "enabled": true,
      "command": "navidad",
      "aliases": ["regalos", "papa"],
      "name": "Regalos de Navidad",
      "emoji": "🎄",
      "keys": 50,
      "startAt": "2026-12-23T00:00",
      "hours": 72,
      "messages": {
        "claimed": "{emoji} @{user} abrió su regalo de {name} y recibió {keys} 🔑. ¡Feliz Navidad!",
        "already": "{emoji} @{user} ya abriste tu regalo. ¡No hay dos regalos por usuario!",
        "notStarted": "{emoji} El evento {name} aún no comenzó.",
        "ended": "{emoji} El evento {name} terminó. ¡Feliz año nuevo!",
        "disabled": "⛔ El evento {name} está desactivado."
      }
    },
    {
      "id": "halloween_2026",
      "enabled": false,
      "command": "calabaza",
      "aliases": ["halloween"],
      "name": "Pacto de Halloween",
      "emoji": "🎃",
      "keys": 50,
      "startAt": "2026-10-31T00:00",
      "hours": 48,
      "messages": {
        "claimed": "{emoji} @{user} recibió {keys} 🔑 del Pacto de Halloween. ¡Que las calabazas te sean propicias!",
        "already": "{emoji} @{user} ya reclamaste tu ofrenda. Las calabazas no perdonan la avaricia.",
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

## Temporada actual y próximas temporadas

**Navidad 2026** ya está configurada y activa: `navidad_2026`, comando `!navidad`
(alias `!regalos`, `!papa`), 50 llaves, del `2026-12-23T00:00` durante `72` horas
(hasta el 26/12). **Halloween 2026** (`!calabaza`) queda desactivado en el JSON.

Para crear una temporada nueva (ej: `navidad_2027`):

1. Ir a **Gacha → Eventos → + Nuevo evento**.
2. Completar `id` nuevo (no reutilizar `navidad_2026`), `command` y `aliases`,
   `name`, `emoji`, `keys`, `startAt` y `hours`.
3. Ajustar los mensajes con la temática de la temporada.
4. **💾 Guardar** y probar en el chat con el comando nuevo.

> Si querés **deshabilitar** un evento sin borrarlo (como se hizo con
> `halloween_2026`), desmarcá *Habilitado* y guardá. El evento sigue listado con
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

1. `node server.js`, escribir `!navidad` dentro de la ventana → recibe 50 llaves.
2. Repetir → mensaje `already`.
3. Reiniciar el backend y repetir → sigue dando `already`.
4. Cambiar `startAt` en el dashboard a una fecha pasada y `hours` corto → `ended`.
5. Cambiar a fecha futura → `notStarted`.
6. Desmarcar *Habilitado* → `disabled`.
