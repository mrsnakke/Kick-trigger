// Interruptor maestro de los puentes externos (YouTube / Twitch).
//
// Cada puente vive en modules/triggers/<plataforma>/ y se conecta solo al WebSocket de
// Streamer.bot. Si la plataforma está deshabilitada acá, NO se llama a init(): no abre
// conexión, no se suscribe, no reintenta cada 5s y no ensucia el log. Se puede encender y
// apagar en caliente desde el dashboard; no hace falta reiniciar el server.
//
// Kick no se puede apagar: entra por el core (webhook) y es la plataforma base.
const fs = require('fs')
const path = require('path')
const sse = require('../sse')

const CONFIG_PATH = path.join(__dirname, 'platforms-data.json')

const DEFAULTS = { youtube: true, twitch: true }

const BRIDGES = {
  youtube: { label: 'YouTube', load: () => require('../triggers/youtube') },
  twitch: { label: 'Twitch', load: () => require('../triggers/twitch') },
}

let cfg = { ...DEFAULTS }
const running = { youtube: false, twitch: false }

function load() {
  cfg = { ...DEFAULTS }
  try {
    if (!fs.existsSync(CONFIG_PATH)) return
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'))
    for (const name of Object.keys(BRIDGES)) {
      if (typeof raw[name] === 'boolean') cfg[name] = raw[name]
    }
  } catch (err) {
    console.warn('[PLATFORMS] No se pudo leer platforms-data.json:', err.message)
  }
}

function save() {
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true })
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2))
  } catch (err) {
    console.warn('[PLATFORMS] No se pudo guardar platforms-data.json:', err.message)
  }
}

function isEnabled(name) {
  return cfg[name] !== false
}

function isConnected(name) {
  if (!running[name]) return false
  try {
    return !!BRIDGES[name].load().isConnected()
  } catch {
    return false
  }
}

function snapshot(name) {
  return {
    label: BRIDGES[name].label,
    enabled: isEnabled(name),
    running: !!running[name],
    connected: isConnected(name),
    host: `${process.env.STREAMERBOT_WS_HOST || '127.0.0.1'}:${process.env.STREAMERBOT_WS_PORT || 8080}`,
  }
}

function getStatus() {
  const out = {}
  for (const name of Object.keys(BRIDGES)) out[name] = snapshot(name)
  return out
}

// Avisa al dashboard sin esperar al WebSocket: al apagar, el close puede tardar.
function broadcast(name) {
  const s = snapshot(name)
  sse.broadcast({
    _source: name,
    type: `${name}:status`,
    connected: s.connected,
    disabled: !s.enabled,
    host: s.host,
  })
}

function apply(name) {
  const { label, load: loadBridge } = BRIDGES[name]
  const enabled = isEnabled(name)

  if (enabled && !running[name]) {
    running[name] = true
    try {
      loadBridge().init()
      console.log(`[PLATFORMS] ${label} habilitado`)
    } catch (err) {
      running[name] = false
      console.error(`[PLATFORMS] No se pudo iniciar ${label}:`, err.message)
    }
  } else if (!enabled && running[name]) {
    running[name] = false
    try {
      loadBridge().stop()
      console.log(`[PLATFORMS] ${label} deshabilitado (sin conexión ni logs)`)
    } catch (err) {
      console.error(`[PLATFORMS] No se pudo detener ${label}:`, err.message)
    }
  } else if (!enabled) {
    console.log(`[PLATFORMS] ${label} deshabilitado`)
  }

  broadcast(name)
}

function setEnabled(name, enabled) {
  if (!BRIDGES[name]) throw new Error(`Plataforma desconocida: ${name}`)
  cfg[name] = !!enabled
  save()
  apply(name)
  return getStatus()
}

// Arranca solo lo que está habilitado. Se llama una vez al levantar el server.
function init() {
  load()
  for (const name of Object.keys(BRIDGES)) apply(name)
}

function handleGet(_req, res) {
  res.json({ platforms: getStatus(), configPath: 'modules/platforms/platforms-data.json' })
}

function handleToggle(req, res) {
  const { platform, enabled } = req.body || {}
  if (!BRIDGES[platform]) return res.status(400).json({ error: 'platform inválida (youtube|twitch)' })
  if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled debe ser true o false' })
  try {
    const platforms = setEnabled(platform, enabled)
    res.json({ ok: true, platforms })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
}

module.exports = { init, load, save, getStatus, setEnabled, handleGet, handleToggle }
