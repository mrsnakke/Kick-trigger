# Diversión — `!memide`

Módulo de bromas para el chat. Actualmente implementa `!memide`: mide al usuario con
un valor **determinista por usuario y día** y Grim (la IA de `vtuber-ai`) le suma un
chiste corto sobre esa medida.

- Ruta: `modules/triggers/diversion/index.js`
- Montado en `/diversion`
- Persistencia: `modules/triggers/diversion/diversion-data.json` (ignorado por git)
- No otorga llaves ni toca la economía del gacha.

## Comandos

| Comando | Descripción | Cooldown |
|---|---|---|
| `!memide` | Te mide. El valor es el mismo todo el día. | 30 s |
| `!memide @usuario` | Compara tu medida del día con la de alguien que ya se midió. | 10 s |
| `!memiderecord` | Tu récord personal + récord del chat. | — |
| `!memidetop` | Top 3 de mediciones del chat. | — |

## Cálculo de la medida

```js
const value = 1 + (fnv1a(`${userId}|${day}|memide-v1`) % 291) / 10  // 1.0 – 30.0
```

- Determinista: spamear no cambia el resultado; al día siguiente cambia.
- Un decimal.

| Rango | Categoría |
|---|---|
| 1.0 – 5.0 | `🐜 modo pulga` |
| 5.1 – 12.0 | `😐 promedio del chat` |
| 12.1 – 18.0 | `😎 respetable` |
| 18.1 – 24.0 | `📏 unidad de medida universal` |
| 24.1 – 29.9 | `🐉 nivel leyenda` |
| 30.0 | `👑 el chat no está listo` |

## Chiste de Grim

`handleMeasure()` (y la comparación) llama a `vtuber.generateJoke(context,
{ maxChars: 150, userName, userId })`:

- Usa `deepseek.complete` con un system prompt corto de Grim: *chiste juguetón, SFW,
  sin insultos reales, una o dos frases, sin romper el personaje*.
- Se envía como un **segundo mensaje** del chat: `🃏 Grim: <chiste>`.
- Timeout de 6 s; si la IA no está configurada (`DEEPSEEK_API_KEY`) o falla, se usa un
  fallback local por categoría (`FUNNY_FALLBACKS`), así el comando nunca queda mudo.

## Persistencia

```json
{
  "users": {
    "123456": {
      "userName": "fulano",
      "count": 4,
      "last": { "value": 17.3, "day": "2026-10-31" },
      "best": { "value": 24.1, "day": "2026-10-25" }
    }
  },
  "chatRecord": { "userId": "123456", "userName": "fulano", "value": 29.9, "day": "2026-10-20" }
}
```

- `count` sube una vez por día.
- `last` guarda la medida del día; si vuelve a escribir, se repite el mismo valor con
  el aviso "ya te medí hoy".
- `best` y `chatRecord` se actualizan al medir.
- Guardado diferido (200 ms) para no escribir en cada mensaje.

Las menciones (`@usuario`) se resuelven con un índice en memoria
`userName → userId` que se alimenta con cada mensaje del chat: **solo se puede comparar
con alguien que ya haya escrito y se haya medido**.

## Endpoint

| Ruta | Método | Descripción |
|---|---|---|
| `/diversion/api/status` | GET | `{ users, totalMeasures, chatRecord, aiAvailable }` |

## Integración en `server.js`

```js
const diversion = require('./modules/triggers/diversion')
// ...
app.use('/diversion', diversion.router)
diversion.init()
```

## Notas

- Tono pícaro pero **SFW**: el chiste vive en el contexto, no en el texto.
- El resultado de `!memide` no persuade ni insulta de verdad; el prompt limita el tono.
