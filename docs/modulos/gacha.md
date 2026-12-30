# Módulo GACHA — Sistema de gacha

Sistema de gacha semi-independiente (con su propio `package.json`) que se monta en el
backend principal bajo `/gacha`. Incluye pulls con pity, banners, inventarios, trades,
dailies y overlays para OBS.

## Estructura

```
GACHA/
├── index.js              # Entry point: conecta con el backend (bus + router + WS)
├── package.json          # Dependencias propias (express, ws, multer, cors, dotenv)
│
├── lib/
│   ├── config.js         # Config (puerto, GitHub, rutas)
│   ├── ws-push.js        # WebSocket push a overlays OBS
│   └── imageUploader.js  # Subida de imágenes a GitHub
│
├── modules/
│   ├── data/store.js     # Store central (inventarios, personajes, banners)
│   ├── gacha/engine.js   # Motor de gacha (pulls, pity, probabilidades)
│   ├── gacha/inventory.js# Gestión de inventarios
│   ├── trades/manager.js # Intercambios y regalos (swap/gift)
│   ├── events/commands.js# Handlers de comandos del chat
│   └── events/seasonal.js# Eventos de temporada (recompensa única + ventana)
│
├── routes/
│   ├── overlay.js        # Endpoints para overlays (view.html)
│   └── admin.js          # Endpoints de administración
│
├── web/                  # Estáticos para overlays OBS
│   ├── index.html        # Animación multi-pull
│   ├── view.html         # Vista de personaje individual
│   └── js/               # JS de overlays
│
└── GachaWish/            # Base de datos de personajes (JSON/img)
```

## Características

- Pulls con **pity** (4★ y 5★) y probabilidades configurables.
- Si el pity de 5⭐ está garantizado pero no quedan 5⭐ nuevos con stock, se entrega un
  5⭐ duplicado **sin consumir stock**: el contador nunca se atasca en 89/90.
  Solo se reporta fallo (y se devuelve la llave) si no hay ningún 5⭐ configurado.
- Reembolso **proporcional**: si fallan 2 de 10 tiradas, se devuelven 2 llaves.
- Banners **standard** y **seasonal**.
- Inventario por usuario (persistencia JSON).
- Los mensajes largos de `!inv`, `!lista` y `!trades` se parten automáticamente en
  trozos de hasta 450 caracteres (190 en YouTube) para respetar el límite del chat.
- Llaves diarias (`!daily`) con reclamo persistente: sobrevive al reinicio.
- **Eventos de temporada** con recompensa única por usuario y fechas configurables
  desde el dashboard (ver [gacha-eventos.md](gacha-eventos.md)).
- **Trades** de 5★ entre usuarios: intercambio real (ambas cartas) o regalo (una carta),
  con aceptación explícita del receptor y expiración a las 24 h.
- Overlays OBS vía WebSocket (`/ws/gacha`).
- Subida de imágenes a GitHub (GachaWish).
- Estadísticas globales.

## Comandos de chat (vía `chat.message.sent`)

| Comando | Descripción | Permiso |
|---|---|---|
| `!daily` | 10 llaves diarias | User |
| `!<evento>` | Evento de temporada (ej: `!navidad`): llaves únicas por usuario en su ventana. Se define en el dashboard → Gacha → Eventos | User |
| `!pull` / `!single` / `!tirada` | 1 pull = 1 llave | User |
| `!multi` / `!x10` | 10 pulls = 10 llaves | User |
| `!inventario` / `!inventory` / `!inv` | Inventario en chat | User |
| `!Sinv` | Inventario en overlay (view.html) | User |
| `!pj <personaje>` | Carta del personaje en overlay | User |
| `!lista` | Personajes disponibles del banner | User |
| `!top` | Top 3 coleccionistas | User |
| `!trade` | Instrucciones de intercambio **y regalo** | User |
| `!trade @usuario <tu_pj> por <su_pj>` | Proponer intercambio 5★ | User |
| `!regalar @usuario <pj>` | Regalar una carta 5★ | User |
| `!ta [@usuario\|#id]` | Aceptar trade/regalo pendiente | User |
| `!tr [@usuario\|#id]` | Rechazar/cancelar trade | User |
| `!trades` | Ver trades pendientes | User |
| `!gachahelp` | Ayuda rápida de comandos | User |
| `!keys @usuario <n>` | Dar llaves | Mod |
| `!givechar @usuario <pj>` | Dar personaje | Mod |
| `!takechar @usuario <pj>` | Quitar personaje | Mod |
| `!resetpity [@u] [4\|5]` | Resetear pity | Mod |
| `!setprob <rareza> <valor>` | Cambiar probabilidad | Mod |
| `!setstock <pj> <n>` | Cambiar stock | Mod |
| `!banner <standard\|seasonal>` | Ver banner | Mod |
| `!seasonal add/remove <pj>` | Gestionar seasonal | Mod |
| `!reload` | Recargar datos | Mod |
| `!cleardata confirm` | Borrar todos los datos | Mod |
| `!gachaconfig` | Ver config | Mod |
| `!charinfo <pj>` | Info personaje | Mod |
| `!announce <msg>` | Anunciar en chat | Mod |

## Cómo tradear (intercambio y regalo)

Solo se pueden tradear cartas **5★**. El receptor siempre debe aceptar: nada se mueve
hasta que escribe el comando de aceptación.

### Intercambio (carta por carta)

1. **Quien inicia** escribe:
   ```
   !trade @usuario TU_CARTA por SU_CARTA
   ```
   Ejemplo: `!trade @Fulano Zero Two por Rem` → tú das Zero Two, Fulano da Rem.
2. El bot avisa a la otra persona. **Quien recibe** escribe:
   ```
   !ta @usuario_del_que_inicia
   ```
   Si solo tiene un trade pendiente, basta con `!ta`.
3. Al aceptar, ambas cartas se intercambian al instante.

### Regalo (una sola carta)

1. **Quien regala** escribe:
   ```
   !regalar @usuario TU_CARTA
   ```
2. **Quien recibe** acepta con `!ta @usuario_del_que_regala`.

### Gestión

- `!trades` — lista tus pendientes (recibidos y enviados, con horas restantes).
- `!tr @usuario` — rechaza (si te lo enviaron) o cancela (si lo enviaste).
- `!trade` sin argumentos — muestra estas instrucciones (también las de regalo) en el chat.
- Los trades expiran a las **24 h** y solo puede haber **uno pendiente por pareja**.
- Se bloquea el trade si alguna de las dos personas ya tiene la carta que iba a recibir
  (así ninguna carta se pierde por duplicado).

## Endpoints HTTP (montados en `/gacha`)

| Ruta | Método | Descripción |
|---|---|---|
| `/api/stats` | GET | Estadísticas globales |
| `/api/commands` | GET | Lista de comandos (usa el dashboard) |
| `/api/view-character?userId&userName&characterName` | GET | Carta de personaje para overlay |
| `/api/trades/:userName` | GET | Trades de un usuario |
| `/api/trade/:id/accept` | POST | Aceptar trade (`:id` = UUID o id corto) |
| `/api/trade/:id/cancel` | POST | Cancelar trade (`:id` = UUID o id corto) |
| `/api/show-character?characterName` | GET | Mostrar personaje |
| `/admin/characters` | GET | Lista de personajes |
| `/admin/character-details/:name` | GET | Detalle de personaje |
| `/admin/character` | POST | Crear personaje (multipart imagen) |
| `/admin/character/:oldName` | PUT | Actualizar personaje |
| `/admin/character/:name` | DELETE | Eliminar personaje |
| `/admin/gacha-config` | GET | Config de gacha |
| `/admin/pity-data` | GET/PUT | Pity |
| `/admin/gacha-config/rarity-probabilities` | PUT | Probabilidades por rareza |
| `/admin/gacha-config/banner-probabilities` | PUT | Probabilidades por banner |
| `/admin/gacha-config/character-stocks` | PUT | Stocks |
| `/admin/seasons` | GET | Seasons |
| `/admin/seasons/:id/stock` | PUT | Stock de season |
| `/admin/seasons/:id/mass-stock` | PUT | Stock masivo |
| `/admin/seasons/:id/add-character` | POST | Añadir personaje a season |
| `/admin/seasons/:id/remove-character/:name` | DELETE | Quitar personaje de season |
| `/admin/user-keys` | GET | Llaves de usuarios |
| `/admin/user-keys/add` | POST | Añadir llaves |
| `/admin/user-keys/add-all` | POST | Añadir llaves a todos |
| `/admin/endpoints` | GET | Lista de endpoints |
| `/admin/clear-all-data?confirm=true` | GET | Borrar todos los datos |
| `/admin/trades` | GET | Trades |
| `/admin/trades/:id` | DELETE | Eliminar trade |
| `/*` (estáticos) | GET | Overlays OBS (`view.html`, `index.html`, js, ...) |

## WebSocket

- **`/ws/gacha`** — comunicación en tiempo real con los overlays de OBS.

## Eventos del bus

**Escucha:** `chat.message.sent` (comandos) y handlers skeleton para
`channel.followed`, `channel.subscription.*`, `livestream.status.updated`,
`moderation.banned`, `kicks.gifted`.

> El handler de `channel.reward.redemption.updated` está **comentado/deshabilitado**
> (los pulls solo se hacen por comandos de chat).

**No emite** eventos al bus; hace broadcast por **SSE** con `_source: 'gacha'`
(tipos `gacha_wish`, `trade_created`, `trade_updated`, ...).
