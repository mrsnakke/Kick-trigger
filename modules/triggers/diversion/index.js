// Módulo Diversión: comandos de broma para el chat (por ahora !memide).
// Patrón B del repo: escucha el bus de chat y expone un router mínimo de estado.
//
// - La medida es determinista por usuario y día: spamear no cambia el resultado.
// - La IA de Grim (vtuber-ai) añade un chiste corto sobre la medida; si no hay
//   IA disponible se usa un fallback local, así el comando nunca queda mudo.
// - Todo lo que se persiste vive en diversion-data.json (ignorado por git).
const fs = require('fs')
const path = require('path')
const { Router } = require('express')
const bus = require('../../../lib/event-bus')
const { sendAsBot } = require('../../chat')
const vtuber = require('../vtuber-ai')

const TAG = 'DIVERSION'
const DATA_FILE = path.join(__dirname, 'diversion-data.json')
const SALT = 'memide-v1'
const MEASURE_COOLDOWN_MS = 30 * 1000
const COMPARE_COOLDOWN_MS = 10 * 1000
const MAX_MEASURE = 30.0
const JOKE_TIMEOUT_MS = 6000

const CATEGORIES = [
  { max: 5.0, label: 'modo pulga', emoji: '🐜' },
  { max: 12.0, label: 'promedio del chat', emoji: '😐' },
  { max: 18.0, label: 'respetable', emoji: '😎' },
  { max: 24.0, label: 'unidad de medida universal', emoji: '📏' },
  { max: 29.9, label: 'nivel leyenda', emoji: '🐉' },
  { max: Infinity, label: 'el chat no está listo', emoji: '👑' },
]

const FUNNY_FALLBACKS = {
  tiny: [
    'con esa medida la regla pidió vacaciones',
    'hasta el microscopio se puso a llorar',
    'el chat tuvo que hacer zoom para verte',
  ],
  small: [
    'la regla dijo "para qué me sacaste si no me ibas a usar"',
    'la humildad se mide en centímetros, y vos tenés de sobra',
    'el chat ya está armando sillas para verte mejor',
  ],
  medium: [
    'un promedio con aspiraciones a histórico',
    'la regla quedó conforme, el chat todavía no',
    'estás en el rango "eh... zafa"',
  ],
  big: [
    'la regla pidió aumento de sueldo',
    'el chat se está acomodando en la tribuna',
    'medida respetable, ego a revisar',
  ],
  legend: [
    'la regla se jubiló a mitad de la medición',
    'el chat tuvo que pedir una regla industrial',
    'medición no apta para personas de corazón débil',
  ],
  legendMax: [
    'la regla se rompió y el chat pide repetirlo en cámara lenta',
    'esto ya es problema del departamento de pesas y medidas',
    'el chat no está listo para lo que acaba de leer',
  ],
}

const data = {
  users: {}, // userId -> { userName, count, last: { value, day }, best: { value, day } }
  chatRecord: null, // { userId, userName, value, day }
}

const aliases = {} // userName lower -> { id, name }
const cooldowns = {} // userId -> timestamp

let initialized = false

// ─── persistencia ───

function loadData() {
  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'))
    if (raw && typeof raw.users === 'object') data.users = raw.users
    if (raw && raw.chatRecord) data.chatRecord = raw.chatRecord
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn(`[${TAG}] No se pudo leer ${path.basename(DATA_FILE)}:`, e.message)
  }
}

let saveTimer = null
function saveData() {
  if (saveTimer) return saveTimer
  saveTimer = setTimeout(async () => {
    saveTimer = null
    try {
      await fs.promises.writeFile(DATA_FILE, JSON.stringify(data, null, 2))
    } catch (e) {
      console.error(`[${TAG}] Error guardando datos:`, e.message)
    }
  }, 200)
  return saveTimer
}

// ─── cálculo de la medida ───

function hash(str) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function today() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function measureFor(userId, day) {
  const raw = hash(`${userId}|${day}|${SALT}`)
  return Math.round((1 + (raw % 291) / 10) * 10) / 10
}

function categoryFor(value) {
  return CATEGORIES.find((c) => value <= c.max) || CATEGORIES[CATEGORIES.length - 1]
}

function formatValue(value) {
  return value.toFixed(1)
}

function jokeBucket(value) {
  if (value <= 5.0) return 'tiny'
  if (value <= 12.0) return 'small'
  if (value <= 18.0) return 'medium'
  if (value <= 24.0) return 'big'
  if (value < MAX_MEASURE) return 'legend'
  return 'legendMax'
}

// ─── chiste de Grim ───

function pickFallback(userName, value) {
  const pool = FUNNY_FALLBACKS[jokeBucket(value)]
  const i = hash(`${userName}|${value}|fallback`) % pool.length
  return pool[i]
}

async function grimJoke(userName, userId, value, { compare = null } = {}) {
  const category = categoryFor(value)
  const context = compare
    ? `${userName} usó !memide para comparar medidas. Grim le midió ${formatValue(value)} cm ` +
      `(${category.label}) y a ${compare.userName} le había medido ${formatValue(compare.value)} cm. ` +
      `Hazle una broma corta a ${userName} sobre esa comparación.`
    : `${userName} usó !memide y Grim le midió ${formatValue(value)} cm (${category.emoji} ${category.label}). ` +
      `Hazle una broma corta y juguetona sobre esa medida.`
  let joke = ''
  try {
    joke = await Promise.race([
      vtuber.generateJoke(context, { maxChars: 150, userName, userId }),
      new Promise((resolve) => setTimeout(() => resolve(''), JOKE_TIMEOUT_MS)),
    ])
  } catch (e) {
    joke = ''
  }
  if (!joke) joke = pickFallback(userName, value)
  return joke
}

// ─── chat ───

async function reply(msg) {
  try {
    await sendAsBot(msg)
  } catch (e) {
    console.error(`[${TAG}] Error enviando chat:`, e.message)
  }
}

function parse(text) {
  const m = String(text || '').trim().match(/^!(\S+)(?:\s+(.+))?$/)
  if (!m) return null
  return { cmd: m[1].toLowerCase(), args: (m[2] || '').trim() }
}

function mentionOf(args) {
  const m = String(args || '').match(/@([\w.-]+)/)
  return m ? m[1].toLowerCase() : null
}

function rememberUser(userId, userName) {
  if (!userName) return
  aliases[userName.toLowerCase()] = { id: userId, name: userName }
}

function knownUser(userId) {
  return data.users[userId] || null
}

function recordLine() {
  if (!data.chatRecord) return 'el chat aún no tiene récord'
  const r = data.chatRecord
  return `${formatValue(r.value)} cm de @${r.userName}`
}

async function handleMeasure(userId, userName, mentionLower) {
  rememberUser(userId, userName)
  const now = Date.now()
  const day = today()

  if (mentionLower && mentionLower !== String(userName).toLowerCase()) {
    handleCompare(userId, userName, mentionLower).catch((e) =>
      console.error(`[${TAG}] Error en comparación:`, e.message)
    )
    return
  }

  if (cooldowns[userId] && now - cooldowns[userId] < MEASURE_COOLDOWN_MS) {
    const wait = Math.ceil((MEASURE_COOLDOWN_MS - (now - cooldowns[userId])) / 1000)
    reply(`@${userName} 📏 la regla se está enfriando, probá en ${wait}s.`)
    return
  }
  cooldowns[userId] = now

  const value = measureFor(userId, day)
  const category = categoryFor(value)

  let u = data.users[userId]
  const firstToday = !u || !u.last || u.last.day !== day
  if (!u) {
    u = data.users[userId] = { userName, count: 0, last: null, best: null }
  }
  u.userName = userName || u.userName
  if (firstToday) {
    u.count = (u.count || 0) + 1
    u.last = { value, day }
    if (!u.best || value > u.best.value) u.best = { value, day }
    if (!data.chatRecord || value > data.chatRecord.value) {
      data.chatRecord = { userId, userName, value, day }
    }
    saveData()
  }

  const already = !firstToday
  const best = u.best ? formatValue(u.best.value) : formatValue(value)
  const prefix = already ? '📏 ya te medí hoy, la regla no miente dos veces: ' : '📏 '
  reply(
    `@${userName} ${prefix}${formatValue(value)} cm — "${category.label} ${category.emoji}". ` +
      `Récord personal: ${best} ｜ Récord del chat: ${recordLine()}`
  )

  const joke = await grimJoke(userName, userId, value)
  if (joke) reply(`🃏 Grim: ${joke}`)
}

async function handleCompare(userId, userName, mentionLower) {
  const now = Date.now()
  if (cooldowns[userId] && now - cooldowns[userId] < COMPARE_COOLDOWN_MS) {
    const wait = Math.ceil((COMPARE_COOLDOWN_MS - (now - cooldowns[userId])) / 1000)
    reply(`@${userName} 📏 dale un respiro a la regla, probá en ${wait}s.`)
    return
  }

  const target = (aliases[mentionLower] && data.users[aliases[mentionLower].id]) || null
  if (!target) {
    reply(`@${userName} 📏 a @${mentionLower} todavía no me dejó medirlo. Que escriba !memide primero.`)
    return
  }
  cooldowns[userId] = now

  const day = today()
  const mine = measureFor(userId, day)
  const theirs = measureFor(aliases[mentionLower].id, day)
  const targetName = target.userName || mentionLower

  if (String(userId) === String(aliases[mentionLower].id)) {
    reply(`@${userName} 📏 medirte contra vos mismo no cuenta como comparación, pero valoro el intento.`)
    return
  }

  const diff = Math.abs(mine - theirs)
  const winner = mine > theirs ? `@${userName}` : (theirs > mine ? `@${targetName}` : null)
  const text = winner
    ? `${winner} le gana por ${formatValue(diff)} cm.`
    : 'Empate exacto. Esto no se ve todos los días.'
  reply(
    `@${userName} 📏 Grim dictaminó ${formatValue(theirs)} para @${targetName} y ${formatValue(mine)} para ti. ${text}`
  )

  const joke = await grimJoke(userName, userId, mine, { compare: { userName: targetName, value: theirs } })
  if (joke) reply(`🃏 Grim: ${joke}`)
}

async function handleRecord(userId, userName) {
  rememberUser(userId, userName)
  const u = data.users[userId]
  const mine = u && u.best
    ? `tu récord: ${formatValue(u.best.value)} cm (${u.best.day}), medido ${u.count || 0} ${u.count === 1 ? 'vez' : 'veces'}`
    : 'todavía no te medí, probá con !memide'
  reply(`@${userName} 🏆 Récord del chat: ${recordLine()} ｜ ${mine}`)
}

async function handleTop(userId, userName) {
  rememberUser(userId, userName)
  const top = Object.entries(data.users)
    .filter(([, u]) => u.best && typeof u.best.value === 'number')
    .sort((a, b) => b[1].best.value - a[1].best.value)
    .slice(0, 3)
  if (top.length === 0) {
    reply(`@${userName} 🏆 nobody se animó todavía. Abrí vos el ranking con !memide.`)
    return
  }
  const medals = ['🥇', '🥈', '🥉']
  const lines = top.map(([id, u], i) => {
    const me = id === String(userId) ? ' (vos)' : ''
    return `${medals[i]} ${u.userName || id}: ${formatValue(u.best.value)}${me}`
  })
  const rank = Object.entries(data.users)
    .filter(([, u]) => u.best && typeof u.best.value === 'number')
    .sort((a, b) => b[1].best.value - a[1].best.value)
    .findIndex(([id]) => id === String(userId))
  const rankStr = rank !== -1 ? ` ｜ Tu puesto: #${rank + 1}` : ''
  reply(`@${userName} 🏆 Top mediciones: ${lines.join('  •  ')}${rankStr}`)
}

async function handleMessage(data_) {
  const payload = data_?.payload || {}
  const content = (payload.content || '').trim()
  const sender = payload.sender || {}
  if (!content || !sender) return

  const userId = String(sender.id ?? sender.user_id ?? sender.identity?.id ?? sender.username ?? '')
  const userName = sender.username || userId
  if (!userId) return

  const parsed = parse(content)
  if (!parsed) return

  rememberUser(userId, userName)

  switch (parsed.cmd) {
    case 'memide': {
      handleMeasure(userId, userName, mentionOf(parsed.args))
        .catch((e) => console.error(`[${TAG}] Error en !memide:`, e.message))
      return
    }
    case 'memiderecord': {
      handleRecord(userId, userName)
        .catch((e) => console.error(`[${TAG}] Error en !memiderecord:`, e.message))
      return
    }
    case 'memidetop': {
      handleTop(userId, userName)
        .catch((e) => console.error(`[${TAG}] Error en !memidetop:`, e.message))
      return
    }
    default:
      return
  }
}

// ─── router ───

const router = Router()

router.get('/api/status', (req, res) => {
  const users = Object.entries(data.users)
  const totalMeasures = users.reduce((s, [, u]) => s + (u.count || 0), 0)
  res.json({
    users: users.length,
    totalMeasures,
    chatRecord: data.chatRecord || null,
    aiAvailable: Boolean(vtuber && typeof vtuber.generateJoke === 'function'),
  })
})

function init() {
  if (initialized) return
  initialized = true
  loadData()
  bus.on('chat.message.sent', (data_) => {
    handleMessage(data_).catch((e) => console.error(`[${TAG}] Error general:`, e.message))
  })
  console.log(`[${TAG}] Módulo Diversión cargado ✅`)
}

module.exports = { router, init }
