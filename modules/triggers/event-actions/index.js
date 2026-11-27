const fs = require('fs')
const path = require('path')
const eventBus = require('../../../lib/event-bus')
const sse = require('../../sse')
const chat = require('../../chat')
const vtuber = require('../vtuber-ai')
const { createKicksAggregator } = require('./kicks-agg')

const CHATTERS_PATH = path.join(__dirname, 'chatters.json')
const CONFIG_PATH = path.join(__dirname, 'event-actions-config.json')

const KNOWN_BOTS = ['botrix', 'grimvtbot', 'mersnakevt']

const PROMO_KEYWORDS = [
  /https?:\/\//i, /www\./i,
  /\b(compr[aeo]|vendo?|venta|descuento|oferta|promocion)\b/i,
  /\b(gana\s+dinero|dinero\s+facil|registrate|visita\s+mi)\b/i,
  /\b(sigue\s+mi|mira\s+mi|checa\s+mi)\b/i
]

const FIRST_MESSAGE_CONTEXT = 'Este es el primer mensaje del día de @{username}. Ignora cualquier historial, relación, nota o estado de ánimo previo: trátalo con cortesía y sin burlas. Responde solo a lo que dijo ahora, sin sarcasmo hiriente ni comentarios secos.'

const DEFAULT_MINIPROMPTS = {
  'channel.chatter.first': 'Contexto: @{username} escribió su primer mensaje del día: "{content}". Trátalo como alguien nuevo: responde una sola oración corta, amable y natural sobre lo que dijo. No asumas confianza, apodos ni datos de conversaciones pasadas; no uses sarcasmo hiriente, burlas ni comentarios secos. No empieces con "bienvenido", "hola" ni "qué gusto verte"; no des un saludo genérico. Si el mensaje no da para más, haz una pregunta sencilla. No uses corchetes.',
  'channel.followed': 'Contexto: @{username} acaba de seguir el canal. Agradécele en una o dos oraciones con una reacción específica, sin la misma fórmula de siempre. No empieces con "bienvenido". No uses corchetes.',
  'channel.subscription.new': 'Contexto: @{username} acaba de suscribirse por primera vez. Reacciona con emoción genuina y agradécele en una o dos oraciones. Menciona algo concreto si el contexto lo permite. No uses corchetes.',
  'channel.subscription.renewal': 'Contexto: @{username} renovó su suscripción. Agradécele por seguir apoyando en una o dos oraciones, con una variante distinta a la fórmula habitual. No uses corchetes.',
  'channel.subscription.gifts': 'Contexto: @{username} regaló suscripciones a la comunidad. Agradece su generosidad en una o dos oraciones, sin sonar a plantilla. No uses corchetes.',
  'channel.reward.redemption.updated': 'Contexto: @{username} canjeó "{reward_title}". Reacciona con una frase corta y específica a esa recompensa. No uses corchetes.',
  'livestream.metadata.updated': 'Contexto: el stream cambió de título o categoría. Nuevo título: "{title}". Reacciona con un comentario breve y concreto. No uses corchetes.',
  'kicks.gifted': 'Contexto: @{username} regaló {amount} KICKS en {count} aporte(s). Agradécele en una sola frase con entusiasmo; escribe la cantidad con letras. No uses corchetes.'
}

// Anti-spam de KICKS: agrupa por usuario, ignora gifts < kicksMinAmount y respeta cooldown por usuario.
const DEFAULT_SETTINGS = { kicksAggWindowMs: 5000, kicksMinAmount: 5, kicksCooldownMs: 60000 }

let chatters = new Set()
let exceptions = new Set()
let miniprompts = {}
let enabled = {}
let settings = { ...DEFAULT_SETTINGS }
let kicksAggregator = null

function loadChatters() {
  try {
    const raw = fs.readFileSync(CHATTERS_PATH, 'utf-8')
    const data = JSON.parse(raw)
    chatters = new Set((data.usernames || []).map(u => u.toLowerCase()))
    exceptions = new Set((data.exceptions || ['mrsnakevt', 'kickbot']).map(u => u.toLowerCase()))
  } catch {
    chatters = new Set()
    exceptions = new Set(['mrsnakevt', 'kickbot'])
    saveChatters()
  }
}

function saveChatters() {
  fs.writeFileSync(CHATTERS_PATH, JSON.stringify({ usernames: [...chatters], exceptions: [...exceptions] }, null, 2), 'utf-8')
}

function resetChatters() {
  chatters = new Set([...exceptions])
  saveChatters()
  console.log('[EVENT-ACTIONS] Chatters reseteados ✅')
}

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf-8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.miniprompts === 'object') {
      miniprompts = parsed.miniprompts
      enabled = parsed.enabled || {}
      settings = { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) }
    } else {
      miniprompts = parsed
      enabled = {}
      settings = { ...DEFAULT_SETTINGS }
    }
  } catch {
    miniprompts = { ...DEFAULT_MINIPROMPTS }
    enabled = {}
    settings = { ...DEFAULT_SETTINGS }
    saveConfig()
  }
}

function saveConfig() {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify({ miniprompts, enabled, settings }, null, 2), 'utf-8')
}

function isKnownBot(username) {
  return KNOWN_BOTS.includes(username.toLowerCase())
}

function isPromotion(content) {
  return PROMO_KEYWORDS.some(r => r.test(content))
}

function emitStatus() {
  sse.broadcast({
    _source: 'event-actions',
    type: 'event-actions:status',
    chattersCount: chatters.size,
    exceptions: [...exceptions]
  })
}

function extractUsername(payload) {
  return (
    payload?.sender?.username ||
    payload?.user?.username ||
    payload?.redeemer?.username ||
    payload?.subscriber?.username ||
    payload?.follower?.username ||
    'unknown'
  )
}

async function onChatMessage(data) {
  const { payload } = data
  const username = (extractUsername(payload)).toLowerCase()
  const content = (payload.content || '').trim()

  if (!username || username === 'unknown') return
  if (isKnownBot(username)) return

  if (chatters.has(username)) return

  chatters.add(username)
  saveChatters()
  emitStatus()

  if (content.startsWith('!grim')) return

  if (isPromotion(content)) {
    const alertMsg = `@MrsnakeVT ponte a chambear hay un bot haciendo promoción en chat: @${username}: "${content.slice(0, 200)}"`
    await chat.sendAsBot(alertMsg).catch(() => {})
    return
  }

  if (enabled['channel.chatter.first'] === false) return

  let prompt = miniprompts['channel.chatter.first']
  if (!prompt) prompt = DEFAULT_MINIPROMPTS['channel.chatter.first']
  // Si el primer mensaje es un comando (!sp, etc.), la IA debe reaccionar al texto, no al comando.
  const messageText = content.replace(/^!\S+\s*/, '').trim() || 'mandó un comando sin texto'
  prompt = prompt.replace(/\{username\}/g, username).replace(/\{content\}/g, messageText)
  const eventContext = FIRST_MESSAGE_CONTEXT.replace(/\{username\}/g, username)

  // freshContext: este evento no debe arrastrar historial/perfil/ánimo previo del usuario.
  await vtuber.processMessage(username, prompt, true, eventContext, false, false, 'viewer', { freshContext: true }).catch(err => {
    console.error('[EVENT-ACTIONS] Error calling vtuber.processMessage:', err.message)
  })
}

function createEventHandler(eventType) {
  return async (data) => {
    if (enabled[eventType] === false) return
    const { payload } = data
    let username = extractUsername(payload)
    let extra = {}

    if (eventType === 'channel.reward.redemption.updated') {
      extra.reward_title = payload?.reward?.title || 'Recompensa'
    } else if (eventType === 'livestream.metadata.updated') {
      extra.title = payload?.title || 'Stream'
    }

    if (!username || username === 'unknown') {
      console.log(`[EVENT-ACTIONS] ${eventType}: username no detectado, payload keys:`, Object.keys(payload || {}))
      return
    }

    let prompt = miniprompts[eventType]
    if (!prompt) prompt = DEFAULT_MINIPROMPTS[eventType] || `[EVENTO: ${eventType}] @${username}`

    prompt = prompt
      .replace(/\{username\}/g, username)
      .replace(/\{reward_title\}/g, extra.reward_title || '')
      .replace(/\{title\}/g, extra.title || '')

    await vtuber.processMessage(username, prompt, true).catch(err => {
      console.error(`[EVENT-ACTIONS] Error calling vtuber.processMessage for ${eventType}:`, err.message)
    })
  }
}

async function flushKicksGift({ username, total, count }) {
  if (enabled['kicks.gifted'] === false) return
  let prompt = miniprompts['kicks.gifted'] || DEFAULT_MINIPROMPTS['kicks.gifted']
  prompt = prompt
    .replace(/\{username\}/g, username)
    .replace(/\{amount\}/g, total)
    .replace(/\{count\}/g, count)
  await vtuber.processMessage(username, prompt, true).catch(err => {
    console.error('[EVENT-ACTIONS] Error calling vtuber.processMessage for kicks.gifted:', err.message)
  })
}

function buildKicksAggregator() {
  kicksAggregator = createKicksAggregator({
    windowMs: settings.kicksAggWindowMs,
    minAmount: settings.kicksMinAmount,
    cooldownMs: settings.kicksCooldownMs,
    onFlush: flushKicksGift
  })
}

function onKicksGifted(data) {
  if (enabled['kicks.gifted'] === false) return
  const { payload } = data
  const username = extractUsername(payload)
  if (!username || username === 'unknown') return
  const amount = Number(payload?.gift?.amount) || 0
  kicksAggregator.push(username.toLowerCase(), amount, { username })
}

function init() {
  loadChatters()
  loadConfig()
  buildKicksAggregator()

  eventBus.on('chat.message.sent', onChatMessage)
  eventBus.on('channel.followed', createEventHandler('channel.followed'))
  eventBus.on('channel.subscription.new', createEventHandler('channel.subscription.new'))
  eventBus.on('channel.subscription.renewal', createEventHandler('channel.subscription.renewal'))
  eventBus.on('channel.subscription.gifts', createEventHandler('channel.subscription.gifts'))
  eventBus.on('channel.reward.redemption.updated', createEventHandler('channel.reward.redemption.updated'))
  eventBus.on('livestream.metadata.updated', createEventHandler('livestream.metadata.updated'))
  eventBus.on('kicks.gifted', onKicksGifted)

  emitStatus()
  console.log('[EVENT-ACTIONS] Módulo cargado ✅')
}

function handleGetConfig(req, res) {
  res.json({
    chattersCount: chatters.size,
    chatters: [...chatters],
    exceptions: [...exceptions],
    miniprompts: miniprompts,
    enabled: enabled,
    settings: settings,
    defaults: DEFAULT_MINIPROMPTS,
    settingsDefaults: DEFAULT_SETTINGS
  })
}

function handleSaveConfig(req, res) {
  const { miniprompts: newMiniprompts, enabled: newEnabled, settings: newSettings } = req.body
  if (newMiniprompts && typeof newMiniprompts === 'object') {
    for (const [key, val] of Object.entries(newMiniprompts)) {
      if (typeof val === 'string' && val.trim()) {
        miniprompts[key] = val.trim()
      }
    }
  }
  if (newEnabled && typeof newEnabled === 'object') {
    for (const [key, val] of Object.entries(newEnabled)) {
      enabled[key] = val === true
    }
  }
  if (newSettings && typeof newSettings === 'object') {
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      const n = Number(newSettings[key])
      if (Number.isFinite(n) && n >= 0) settings[key] = n
    }
    buildKicksAggregator()
  }
  saveConfig()
  console.log('[EVENT-ACTIONS] Config guardada ✅')
  res.json({ ok: true, message: 'Config guardada' })
}

function handleResetChatters(req, res) {
  resetChatters()
  emitStatus()
  sse.broadcast({
    _source: 'event-actions',
    type: 'event-actions:reset',
    chattersCount: chatters.size,
    exceptions: [...exceptions]
  })
  res.json({ ok: true, message: 'Chatters reiniciados' })
}

function handleToggle(req, res) {
  const { event, eventEnabled } = req.body
  if (event && typeof eventEnabled === 'boolean') {
    enabled[event] = eventEnabled
    saveConfig()
    console.log(`[EVENT-ACTIONS] ${event} ${eventEnabled ? 'activado' : 'desactivado'} ✅`)
    res.json({ ok: true, message: `Evento ${eventEnabled ? 'activado' : 'desactivado'}` })
  } else {
    res.status(400).json({ ok: false, message: 'Formato inválido: se requiere { event: string, eventEnabled: boolean }' })
  }
}

function handleGetExceptions(req, res) {
  res.json({ chatters: [...chatters], exceptions: [...exceptions] })
}

function handleAddException(req, res) {
  const { username } = req.body
  if (!username || typeof username !== 'string' || !username.trim()) {
    return res.status(400).json({ ok: false, message: 'username requerido' })
  }
  exceptions.add(username.trim().toLowerCase())
  saveChatters()
  emitStatus()
  console.log(`[EVENT-ACTIONS] Excepción añadida: ${username.trim().toLowerCase()}`)
  res.json({ ok: true, exceptions: [...exceptions] })
}

function handleRemoveException(req, res) {
  const { username } = req.body
  if (!username || typeof username !== 'string' || !username.trim()) {
    return res.status(400).json({ ok: false, message: 'username requerido' })
  }
  exceptions.delete(username.trim().toLowerCase())
  saveChatters()
  emitStatus()
  console.log(`[EVENT-ACTIONS] Excepción removida: ${username.trim().toLowerCase()}`)
  res.json({ ok: true, exceptions: [...exceptions] })
}

init()

module.exports = { handleGetConfig, handleSaveConfig, handleResetChatters, handleToggle, handleGetExceptions, handleAddException, handleRemoveException }
