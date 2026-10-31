# Plataformas — encender/apagar YouTube y Twitch

## Objetivo

Poder **deshabilitar los puentes de YouTube y Twitch desde el dashboard** cuando no se están
usando, sin reiniciar el backend. Una plataforma apagada **no abre el WebSocket**, no se
suscribe, no procesa eventos y no sigue reintentando la conexión cada 5s, así que tampoco
ensucia el log de fondo.

Kick no se apaga: entra por el webhook del core y es la plataforma base.

## Dónde se guarda

`modules/platforms/platforms-data.json`

```json
{
  "youtube": true,
  "twitch": true
}
```

- `true` = habilitada (se conecta al arrancar).
- `false` = deshabilitada (no llama a `init()`).
- Si el archivo falta o está corrupto, el default es **habilitadas** (comportamiento anterior).

## Cómo funciona

```
modules/platforms/index.js
   ├─ load()   lee platforms-data.json
   ├─ init()   al arrancar el server: init() solo de las habilitadas
   └─ setEnabled(platform, enabled)
         ├─ guarda el JSON
         ├─ enabled=true  → bridge.init()   (conecta / reconecta)
         └─ enabled=false → bridge.stop()   (cierra y no reintenta)
```

- Los bridges son los de siempre (`modules/triggers/youtube/` y `modules/triggers/twitch/`,
  sobre `lib/streamerbot.js`). Este módulo solo decide si se les llama o no.
- `stop()` invalida la conexión vigente para que el `close` viejo **no** dispare un reconnect:
  se puede apagar y volver a encender sin quedar con dos WebSockets abiertos.
- Un mensaje originado en una plataforma apagada no existe (no llega al bus). Si algún envío
  pendiente intenta usar el bridge apagado, `send()` rechaza con un error visible.

## API

| Ruta | Método | Body | Descripción |
|---|---|---|---|
| `/api/platforms` | GET | — | Estado de cada plataforma |
| `/api/platforms/toggle` | POST | `{ "platform": "youtube", "enabled": false }` | Cambia y persiste |

Respuesta (ambos endpoints):

```json
{
  "platforms": {
    "youtube": { "label": "YouTube", "enabled": true, "running": true, "connected": true, "host": "127.0.0.1:8080" },
    "twitch":  { "label": "Twitch",  "enabled": false, "running": false, "connected": false, "host": "127.0.0.1:8080" }
  }
}
```

`enabled` es la preferencia guardada; `running` indica si el bridge está prendido;
`connected` es el WebSocket realmente abierto contra Streamer.bot.

## Dashboard

En la barra superior hay dos badges (`● YT`, `● TWITCH`) que reflejan el estado. Al hacer
clic abren la pestaña **⚙ Plataformas**, donde cada una tiene un switch:

- **Apagada** → gris, “no conecta ni loguea”.
- **Habilitada sin Streamer.bot** → ámbar, esperando conexión.
- **Conectada** → verde.

El cambio se aplica al instante y se guarda en el JSON; no hace falta reiniciar.

## SSE

Al cambiar el estado, y también cuando el bridge abre o cierra, se emite:

```json
{ "_source": "youtube", "type": "youtube:status", "connected": true, "disabled": false, "host": "127.0.0.1:8080" }
```

`disabled: true` es el estado de una plataforma apagada desde el dashboard. Antes de este
módulo ese campo no existía; los consumidores que solo miraban `connected` siguen funcionando.

## Ver también

- [youtube.md](youtube.md) — puente de YouTube
- [twitch.md](twitch.md) — puente de Twitch
- [arquitectura.md](../arquitectura.md#plataformas-que-entran-al-bus) — plataformas que entran al bus
- [referencia/endpoints.md](../referencia/endpoints.md) — endpoints HTTP
