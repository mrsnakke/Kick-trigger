const express = require('express')
const http = require('http')
const path = require('path')
const os = require('os')

// -- Colorear [TAGS] en consola --
;(() => {
  const TAG_COLORS = {
    'VTUBER-AI': '\x1b[35m',  'VOZ': '\x1b[36m',       'VOICE-CHAT': '\x1b[36m',
    'SEND-BOT': '\x1b[33m',   'HEARTBEAT': '\x1b[90m',  'FWD': '\x1b[90m',
    'TUNNEL': '\x1b[32m',     'GACHA': '\x1b[33m',      'STORE': '\x1b[33m',
    'ENGINE': '\x1b[33m',     'CMDS': '\x1b[33m',       'INV': '\x1b[33m',
    'ADMIN': '\x1b[33m',      'TRADE': '\x1b[33m',      'WS': '\x1b[90m',
    'TTS2': '\x1b[94m',       'CHATBOT': '\x1b[32m',    'MUSIC': '\x1b[32m',
    'Strinova': '\x1b[36m',   'OBS-Actions': '\x1b[35m','OBS': '\x1b[35m',
    'EVENT-ACTIONS': '\x1b[35m', 'FIGHT': '\x1b[31m',   'GrimMemory': '\x1b[35m',
    'Store': '\x1b[33m',      'WEBHOOK': '\x1b[36m',    'SSE': '\x1b[90m',
    'SUB': '\x1b[32m',        'YOUTUBE': '\x1b[31m',    'TWITCH': '\x1b[35m',
    'PLATFORMS': '\x1b[36m', 'DIVERSION': '\x1b[32m',
  }
  const RST = '\x1b[0m'
  const re = /\[([A-Za-z0-9_-]+)\]/
  function colorize(args) {
    if (!args.length) return args
    const s = String(args[0])
    const m = s.match(re)
    if (m && TAG_COLORS[m[1]]) {
      args[0] = s.replace(m[0], TAG_COLORS[m[1]] + m[0] + RST)
    }
    return args
  }
  const origLog = console.log
  const origErr = console.error
  const origWarn = console.warn
  console.log = (...a) => origLog.apply(console, colorize(a))
  console.error = (...a) => origErr.apply(console, colorize(a))
  console.warn = (...a) => origWarn.apply(console, colorize(a))
})()
const config = require('./lib/config')
const state = require('./lib/state')
const auth = require('./modules/auth')
const webhook = require('./modules/webhook')
const chat = require('./modules/chat')
const tunnel = require('./modules/tunnel')
const sse = require('./modules/sse')
const events = require('./modules/events')
const forwarder = require('./lib/forwarder')
const ttsTrigger = require('./modules/triggers/TTS2')
const gacha = require('./modules/triggers/GACHA')
const vtuber = require('./modules/triggers/vtuber-ai')
const eventActions = require('./modules/triggers/event-actions')
const obsActions = require('./modules/triggers/obs-actions')
const music = require('./modules/triggers/Music')
const chatbot = require('./modules/triggers/chatbot')
const strinova = require('./modules/triggers/strinova-app')
const fighting = require('./modules/triggers/fighting')
const diversion = require('./modules/triggers/diversion')
const sevenTv = require('./modules/7tv')
const profile = require('./modules/profile')
const chatwidgetConfig = require('./modules/chatwidget-config')
const platforms = require('./modules/platforms')
const voiceChat = require('./modules/triggers/voice-chat')

const app = express()
const server = http.createServer(app)

function getLanIp() {
  try {
    for (const list of Object.values(os.networkInterfaces())) {
      for (const n of list || []) {
        if (n.family === 'IPv4' && !n.internal) return n.address
      }
    }
  } catch {}
  return null
}
state.lanIp = getLanIp()

// -- Preservar raw body para validación webhook --
app.use(express.json({
  verify: (req, _res, buf) => { req.rawBody = buf }
}))
app.use(express.static(path.join(__dirname, 'public')))

// -- Auth --
app.get('/auth/login', auth.login)
app.get('/auth/callback', auth.callback)
app.get('/auth/bot/login', auth.botLogin)
app.get('/auth/bot/callback', auth.callback)

// -- Webhook --
app.all('/webhook/kick', webhook.handle)

// -- SSE --
app.get('/api/events', sse.handle)

// -- Chat --
app.post('/api/chat/send', express.json(), chat.send)

// -- 7TV & Profile --
app.get('/api/7tv/:userId', sevenTv.handler)
app.get('/api/profile/:username', profile.handler)

// -- ChatWidget --
app.use('/chatwidget', express.static(path.join(__dirname, 'public/chatwidget')))
app.get('/emotes', (_req, res) => res.sendFile(path.join(__dirname, 'public/chatwidget/emotes.html')))
app.get('/api/chatwidget/config', chatwidgetConfig.handleGet)
app.post('/api/chatwidget/config', express.json(), chatwidgetConfig.handlePost)

// -- Chat como Bot --
app.post('/api/chat/send-bot', express.json(), async (req, res) => {
  try {
    const { content, reply_to_message_id } = req.body
    console.log('[SEND-BOT] Enviando:', content?.slice(0, 50));
    if (!state.botTokens) {
      console.error('[SEND-BOT] botTokens es null');
      return res.status(400).json({ error: 'Bot no autenticado. Hacé clic en "Autorizar Bot".' })
    }
    const data = await chat.sendAsBot(content, reply_to_message_id)
    console.log('[SEND-BOT] Respuesta:', JSON.stringify(data));
    res.json(data)
  } catch (err) {
    console.error('[SEND-BOT] Error:', err.message)
    res.status(400).json({ error: err.message })
  }
})

// -- Estado --
app.get('/api/status', (req, res) => {
  res.json({
    authenticated: !!state.tokens,
    botAuthenticated: !!state.botTokens,
    clientId: !!config.CLIENT_ID,
    tunnelUrl: state.tunnelUrl,
    broadcasterUserId: state.broadcasterUserId,
    channelSlug: state.channelSlug,
    eventsCounter: state.eventsCounter,
    sseClients: state.sseClients.length,
    lanIp: state.lanIp,
    platforms: platforms.getStatus()
  })
})

// -- Plataformas externas (YouTube / Twitch): interruptor persistente --
app.get('/api/platforms', platforms.handleGet)
app.post('/api/platforms/toggle', express.json(), platforms.handleToggle)

// -- Suscripción a eventos --
app.get('/api/events/subscriptions', events.listHandler)
app.post('/api/events/subscribe', events.subscribeHandler)

// -- Túnel --
app.post('/api/tunnel/start', tunnel.startHandler)
app.post('/api/tunnel/stop', tunnel.stopHandler)

// -- TTS --
app.get('/api/tts/config', ttsTrigger.handleGetConfig)
app.post('/api/tts/config', express.json(), ttsTrigger.handleSaveConfig)
app.get('/api/tts/user-aliases', ttsTrigger.handleGetUserAliases)
app.post('/api/tts/user-alias/delete', express.json(), ttsTrigger.handleDeleteUserAlias)
app.post('/api/tts/toggle', express.json(), ttsTrigger.handleToggleBot)
app.get('/api/tts/status', ttsTrigger.handleGetStatus)
app.get('/api/tts/voices', ttsTrigger.handleGetVoices)
app.get('/api/tts/health', ttsTrigger.handleVoiceHealth)
app.get('/api/tts/outputs', ttsTrigger.handleGetOutputs)
app.post('/api/tts/speak-now', express.json(), ttsTrigger.handleSpeakNow)
app.post('/api/tts/speak-queue', express.json(), ttsTrigger.handleSpeakQueue)
app.get('/api/tts/queue', ttsTrigger.handleGetQueue)
app.delete('/api/tts/queue', ttsTrigger.handleClearQueue)
app.get('/api/tts/events', ttsTrigger.handleSSE)
ttsTrigger.init()

// -- VTUBER-AI --
app.get('/api/vtuber/status', vtuber.handleGetStatus)
app.get('/api/vtuber/config', vtuber.handleGetConfig)
app.post('/api/vtuber/config', express.json(), vtuber.handleSaveConfig)
app.post('/api/vtuber/test', express.json(), vtuber.handleTest)
app.post('/api/vtuber/vts/connect', vtuber.handleVTSConnect)
app.post('/api/vtuber/vts/disconnect', vtuber.handleVTSDisconnect)
app.get('/api/vtuber/vts/status', vtuber.handleVTSStatus)
app.post('/api/vtuber/vts/expression', express.json(), vtuber.handleVTSExpression)
app.post('/api/vtuber/vts/hotkey', express.json(), vtuber.handleVTSHotkey)
app.get('/api/vtuber/vts/params', vtuber.handleVTSParams)
app.post('/api/vtuber/vts/param', express.json(), vtuber.handleVTSInjectParam)
app.post('/api/vtuber/memory/clear', express.json(), vtuber.handleClearMemory)
app.get('/api/vtuber/memory/stats', vtuber.handleMemoryStats)
app.get('/api/vtuber/mood', vtuber.handleMoodStatus)
app.get('/api/vtuber/lore', vtuber.handleGetLore)
app.post('/api/vtuber/lore', express.json(), vtuber.handleSaveLore)
app.delete('/api/vtuber/lore/:id', vtuber.handleDeleteLore)
app.get('/api/vtuber/stats', vtuber.handleStreamStats)
app.get('/api/vtuber/actions', vtuber.handleActionAudit)

// -- Voice Chat (voz privada → Grim → TTS) --
// Encendido manual desde el dashboard: no levanta Python al iniciar el backend.
app.use('/api/voice-chat', voiceChat.router)

// -- Event Actions --
app.get('/api/event-actions/config', eventActions.handleGetConfig)
app.post('/api/event-actions/config', express.json(), eventActions.handleSaveConfig)
app.post('/api/event-actions/reset-chatters', express.json(), eventActions.handleResetChatters)
app.post('/api/event-actions/toggle', express.json(), eventActions.handleToggle)
app.get('/api/event-actions/exceptions', eventActions.handleGetExceptions)
app.post('/api/event-actions/exceptions', express.json(), eventActions.handleAddException)
app.post('/api/event-actions/exceptions/remove', express.json(), eventActions.handleRemoveException)

// -- GACHA --
gacha.initWs(server)
app.use('/gacha', gacha.router)

// -- OBS-Actions --
app.use('/obs-actions', obsActions.router)
obsActions.init()

// -- Music --
app.use('/music', music.router)
music.init()

// -- Chatbot --
app.use('/chatbot', chatbot.router)
chatbot.init()

// -- Strinova App --
strinova.initWs(server)
app.use('/strinova', strinova.router)

// -- Fighting Chat --
app.use('/fighting', fighting.router)

// -- Diversión (!memide y compañía) --
app.use('/diversion', diversion.router)
diversion.init()

// -- Shutdown --
app.post('/api/shutdown', (_req, res) => {
  res.json({ ok: true })
  tunnel.setTunnelIntentionalStop(true)
  const tp = tunnel.getTunnelProcess()
  if (tp) tp.kill()
  setTimeout(() => process.exit(0), 500)
})

// -- Heartbeat: verificar suscripciones cada 5 min y reparar --
async function heartbeat() {
  if (!state.tokens) return
  try {
    await auth.ensureValidToken()
    state.authFailCount = 0
    if (!state.tunnelUrl || !tunnel.getTunnelProcess()) {
      await tunnel.startTunnel()
      return
    }
    const subs = await events.listSubscriptions()
    if (!subs || subs.length < 10) {
      console.log('[HEARTBEAT] suscripciones perdidas, re-subscribiendo...')
      sse.broadcast({ type: 'subscription', event: 'all', status: 'error', message: 'Re-subscribiendo...' })
      await events.subscribeToEvents()
    } else {
      console.log('[HEARTBEAT] OK')
    }
  } catch (err) {
    console.log('[HEARTBEAT]', err.message)
  }
}

process.on('uncaughtException', err => console.error('[FATAL] uncaughtException:', err))
process.on('unhandledRejection', err => console.error('[FATAL] unhandledRejection:', err))

chatwidgetConfig.load()

// -- Arranque --
server.listen(config.PORT, async () => {
  console.log(`\n╔══════════════════════════════════════╗`)
  console.log(`║   Kick Backend                      ║`)
  console.log(`║   http://localhost:${config.PORT}              ║`)
  console.log(`╚══════════════════════════════════════╝\n`)
  if (!config.CLIENT_ID) console.warn('⚠  Configura KICK_CLIENT_ID y KICK_CLIENT_SECRET en .env o variables de entorno')

  // Iniciar forwarder si hay URLs configuradas
  if (config.FORWARD_URLS.length) {
    forwarder.init()
    console.log('[FWD] Reenviando eventos a:', config.FORWARD_URLS.join(', '))
  }

  // Cargar tokens ANTES de fetchPublicKey para evitar race condition con SSE
  if (auth.loadTokens()) auth.autoFlow().catch(() => {})
  if (auth.loadBotTokens()) auth.botAutoFlow().catch(() => {})
  await webhook.fetchPublicKey()

  // Iniciar módulo GACHA
  gacha.init().catch(e => console.error('[GACHA] Error init:', e.message))

  // Iniciar módulo Strinova
  strinova.init()

  // Puentes de YouTube y Twitch (WebSocket de Streamer.bot). Solo arrancan los habilitados
  // en modules/platforms/platforms-data.json; se pueden encender/apagar desde el dashboard.
  platforms.init()

  // Iniciar módulo Music
  setTimeout(() => music.init().catch(e => console.error('[MUSIC] Error init:', e.message)), 5000)

  // Delay inicial antes de subscribir y de iniciar túnel, para que los servicios se estabilicen
  await new Promise(r => setTimeout(r, 3000))

  // Iniciar túnel Cloudflare con reintentos
  async function initTunnelWithRetry(attempts = 3, delay = 5000) {
    for (let i = 0; i < attempts; i++) {
      try {
        console.log(`[TUNNEL] Intentando iniciar túnel (intento ${i + 1}/${attempts})...`)
        await tunnel.startTunnel()
        if (state.tunnelUrl) {
          console.log('[TUNNEL] Túnel iniciado con éxito!')
          return
        }
      } catch (err) {
        console.error('[TUNNEL] Error al iniciar túnel:', err.message)
      }
      if (i < attempts - 1) await new Promise(r => setTimeout(r, delay))
    }
    console.error('[TUNNEL] Fallo al iniciar el túnel después de varios intentos.')
  }
  initTunnelWithRetry()

  setInterval(heartbeat, 300000)

  // Último módulo en iniciar: el fight server (proceso hijo en :3001)
  fighting.init()

  // -- Voice Chat (Python VOz server) --
  // Apagado por defecto: solo detecta si ya estaba corriendo y engancha el hotkey.
  // El arranque real lo hace el botón "Iniciar Voice Chat" del dashboard.
  voiceChat.init()

  console.log(`\n  Abrí http://localhost:${config.PORT} en tu navegador\n`)
})
