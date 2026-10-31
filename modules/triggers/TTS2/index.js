const eventBus = require('../../../lib/event-bus')
const sse = require('../../sse')
const chat = require('../../chat')
const { exec } = require('child_process')
const path = require('path')
const fs = require('fs')

// ─── Config ────────────────────────────────────────────────
const CONFIG_PATH = path.join(__dirname, 'config.json')
const DATA_PATH = path.join(__dirname, 'tts-data.json')

// Voces locales instaladas en TTS\ (adaptador Narrator, sin internet).
// Las voces online de Edge quedan deshabilitadas porque Microsoft cerro el
// WebSocket; ver docs/modulos/tts.md.
const VOICE_NAMES = { "1": "Sabina", "3": "Raul", "2": "Helena", "11": "Jorge", "12": "Alvaro", "13": "Elvira", "24": "Dalia" }
// Voz exclusiva del bot (Grim). No se ofrece a los usuarios del chat.
const BOT_ONLY_ALIASES = new Set(['24'])
// Alias que se muestran en !voz (orden de presentacion).
const CHAT_VOICE_ALIASES = ['11', '12', '13', '1', '2', '3']
// Voz por defecto para usuarios sin alias (Sabina).
const DEFAULT_VOICE_ALIAS = '1'
// Descripcion EXACTA de la voz en SAPI. Se compara con -eq en PowerShell para
// no confundir "Microsoft Elvira (Natural)" con "Microsoft Elvira Online (Natural)".
const VOICE_SAPI_DESCRIPTION = {
  '1': 'Microsoft Sabina Desktop - Spanish (Mexico)',
  '3': 'Microsoft Raul - Spanish (Mexico)',
  '2': 'Microsoft Helena Desktop - Spanish (Spain)',
  '11': 'Microsoft Jorge (Natural) - Spanish (Mexico)',
  '12': 'Microsoft Alvaro (Natural) - Spanish (Spain)',
  '13': 'Microsoft Elvira (Natural) - Spanish (Spain)',
  '24': 'Microsoft Dalia (Natural) - Spanish (Mexico)'
}
// Fallback si una voz falla al hablar (p. ej. la voz se borro del sistema).
const VOICE_FALLBACK = { '1': '3', '3': '1', '2': '1', '11': '3', '12': '3', '13': '1', '24': '11' }
const VOICE_BY_NAME = Object.fromEntries(
  Object.entries(VOICE_NAMES).filter(([k]) => !BOT_ONLY_ALIASES.has(k)).map(([k, v]) => [v.toLowerCase(), k])
)
const TTS_TIMEOUT_MS = 180000

let tts2Config
function loadTTS2Config() {
  tts2Config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'))
}
loadTTS2Config()

let data = {
  config: { COMMAND: '!sp', MAX_TEXT_LENGTH: 600, KICKBONKS_URL: 'http://192.168.1.127:3030', FORCE_SABINA: false },
  bannedWords: ['cara de gato', 'Caradegato', 'puto', 'puta', 'maricon', 'pendejo'],
  userAliases: {}
}

// Migración: alias de las antiguas voces online -> voz local equivalente.
// 21 Alvaro Online  -> 12 Alvaro (Natural)
// 22 Elvira Online  -> 13 Elvira (Natural)
// 23 Ximena Online  -> 11 Jorge (Natural)   (no hay Ximena local)
// 24 Dalia Online   -> 24 Dalia (Natural)
// 25 Jorge Online   -> 11 Jorge (Natural)
const ALIAS_MIGRATION = { '21': '12', '22': '13', '23': '11', '25': '11', '5': '1', '6': '3' }

const OLD_DATA_PATH = path.join(__dirname, '..', 'tts', 'tts-data.json')
function load() {
  try {
    if (fs.existsSync(DATA_PATH)) {
      data = { ...data, ...JSON.parse(fs.readFileSync(DATA_PATH, 'utf-8').replace(/^\uFEFF/, '')) }
    } else if (fs.existsSync(OLD_DATA_PATH)) {
      const old = JSON.parse(fs.readFileSync(OLD_DATA_PATH, 'utf-8'))
      data.config = { COMMAND: old.config?.COMMAND || '!sp', MAX_TEXT_LENGTH: old.config?.MAX_TEXT_LENGTH || 600, KICKBONKS_URL: old.config?.KICKBONKS_URL || 'http://192.168.1.127:3030' }
      data.bannedWords = old.bannedWords || data.bannedWords
      if (old.userAliases) {
        const nameToAlias = Object.fromEntries(Object.entries(VOICE_NAMES).map(([k, v]) => [v.toLowerCase(), k]))
        data.userAliases = {}
        for (const [k, v] of Object.entries(old.userAliases)) {
          const alias = nameToAlias[v.voice?.toLowerCase()]
          data.userAliases[k] = { username: v.username, voice: alias || DEFAULT_VOICE_ALIAS, updatedAt: v.updatedAt }
        }
      }
      save()
    }
  } catch (e) { console.error('[TTS2] Error loading data:', e.message) }
  if (data.config && data.config.FORCE_SABINA === undefined) data.config.FORCE_SABINA = false
  // Repara alias guardados que ya no existen (voces online retiradas).
  let migrated = false
  for (const [key, entry] of Object.entries(data.userAliases || {})) {
    if (!VOICE_NAMES[entry.voice]) {
      entry.voice = ALIAS_MIGRATION[entry.voice] || DEFAULT_VOICE_ALIAS
      migrated = true
    } else if (BOT_ONLY_ALIASES.has(entry.voice) && key !== 'grim') {
      entry.voice = ALIAS_MIGRATION[entry.voice] || DEFAULT_VOICE_ALIAS
      migrated = true
    }
  }
  if (migrated) save()
}
function save() {
  try { fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2), 'utf-8') }
  catch (e) { console.error('[TTS2] Error writing data:', e.message) }
}
load()

// ─── PowerShell SAPI ──────────────────────────────────────
function runPS(script, { timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    // exec() mata el proceso hijo al vencer el timeout; sin esto una voz
    // colgada bloqueaba la cola para siempre.
    exec(`powershell -NoProfile -EncodedCommand "${encoded}"`, { encoding: 'utf8', timeout, windowsHide: true }, (err, stdout) => {
      if (err) {
        if (err.killed) return reject(new Error('tiempo de espera agotado (' + timeout + ' ms)'))
        return reject(err)
      }
      resolve(stdout ? stdout.trim().split('\r\n').filter(Boolean) : [])
    })
  })
}

// Lineas PS que crean $v y seleccionan la voz. Si hay voiceName, la busca por
// nombre (robusto ante cambios de indices del adapter); si no, usa el indice.
function voiceSelectLines(voiceIndex, sapiDescription) {
  const vi = voiceIndex ?? 0
  const lines = [`$v = New-Object -ComObject SAPI.SpVoice`, `$voices = $v.GetVoices()`]
  if (sapiDescription) {
    // Match EXACTO por descripcion: evita coger "X Online (Natural)" cuando la
    // voz local se llama igual, y viceversa.
    const pattern = `'${sapiDescription.replace(/'/g, "''")}'`
    lines.push(`$idx = -1`)
    lines.push(`for ($i = 0; $i -lt $voices.Count; $i++) { if ($voices.Item($i).GetDescription() -eq ${pattern}) { $idx = $i; break } }`)
    lines.push(`if ($idx -lt 0 -and $voices.Count -gt ${vi}) { $idx = ${vi} }`)
    lines.push(`if ($idx -ge 0) { $v.Voice = $voices.Item($idx) }`)
  } else {
    lines.push(`if ($voices.Count -gt ${vi}) { $v.Voice = $voices.Item($vi) }`)
  }
  return lines
}

function voiceNameForAlias(alias) {
  return VOICE_SAPI_DESCRIPTION[alias] || null
}

// "#texto" = segmento lento (rate -3). Se parte igual que antes.
function parseSegments(text) {
  const parts = text.split(/(\*[^\s*]+)/)
  return parts.filter(Boolean).map(p => {
    if (p.startsWith('*')) return { text: p.slice(1), rate: -3 }
    return { text: p, rate: 0 }
  })
}

// Marca para cambiar de voz en medio de una frase (voz de Grim femenina /
// masculina). El bot la inserta como "|v11|" en el texto.
const VOICE_MARKER_RE = /\|v(\d+)\|/g

function splitByVoiceMarker(text) {
  const out = []
  let last = 0
  VOICE_MARKER_RE.lastIndex = 0
  let m
  while ((m = VOICE_MARKER_RE.exec(text))) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) })
    out.push({ voice: m[1] })
    last = m.index + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last) })
  return out
}

// Segmentos finales: [{ text, rate, voice }]. `voice` solo aparece en los
// segmentos posteriores a un cambio de personaje; el resto usa la voz base.
function buildSegments(text) {
  return splitByVoiceMarker(text).flatMap(part => {
    if (part.voice !== undefined) return [{ voice: part.voice }]
    return parseSegments(part.text).map(s => ({ ...s, voice: null }))
  })
}

function speakSegmented(voiceIndex, outputIndex, segments, voiceName, { dryRun = false } = {}) {
  const oi = outputIndex ?? 0
  let lines = voiceSelectLines(voiceIndex, voiceName)
  lines.push(`$outs = $v.GetAudioOutputs()`)
  lines.push(`$target = $null`)
  // Priorizar CABLE-A / VoiceMeeter primero (lo que quiere el usuario)
  lines.push(`for ($i = 0; $i -lt $outs.Count; $i++) { try { $desc = $outs.Item($i).GetDescription(); if ($desc -match 'CABLE-A|CABLE A|VoiceMeeter Input|VoiceMeeter VAIO3|VoiceMeeter AUX Input') { $target = $outs.Item($i); break } } catch {} }`)
  // Si no encuentra esos, buscar cualquier VoiceMeeter/CABLE
  lines.push(`if ($target -eq $null) { for ($i = 0; $i -lt $outs.Count; $i++) { try { $desc = $outs.Item($i).GetDescription(); if ($desc -match 'VoiceMeeter|VB-Audio|CABLE') { $target = $outs.Item($i); break } } catch {} } }`)
  // Si sigue sin encontrar, usar el índice guardado
  lines.push(`if ($target -eq $null -and $outs.Count -gt ${oi}) { try { $target = $outs.Item(${oi}) } catch {} }`)
  // Último recurso
  lines.push(`if ($target -eq $null -and $outs.Count -gt 0) { try { $target = $outs.Item(0) } catch {} }`)
  lines.push(`if ($target -ne $null) { try { $v.AudioOutput = $target } catch {} }`)
  for (const seg of segments) {
    if (seg.voice) {
      // Cambio de personaje: el bot cambia $v.Voice sin reiniciar el proceso.
      const desc = voiceNameForAlias(seg.voice)
      if (desc) {
        const pattern = `'${desc.replace(/'/g, "''")}'`
        lines.push(`$vi2 = -1`)
        lines.push(`for ($i = 0; $i -lt $voices.Count; $i++) { if ($voices.Item($i).GetDescription() -eq ${pattern}) { $vi2 = $i; break } }`)
        lines.push(`if ($vi2 -ge 0) { $v.Voice = $voices.Item($vi2) }`)
      }
      continue
    }
    if (!seg.text) continue
    lines.push(`$v.Rate = ${seg.rate}`)
    lines.push(`$v.Speak('${seg.text.replace(/'/g, "''")}')`)
  }
  if (dryRun) return lines.join('\n')
  return runPS(lines.join('\n'), { timeout: TTS_TIMEOUT_MS })
}

// ─── Queue ─────────────────────────────────────────────────
let queue = []
let processing = false
let msgIdCounter = 0
let currentId = null
let sseClients = []

function qState(q, sid) {
  return q.map(i => ({ id: i.id, text: i.text, origin: i.origin || null, voiceAlias: i.voiceAlias, status: i.id === sid ? 'speaking' : 'waiting' }))
}

function broadcastQueue() {
  const data = { queue: qState(queue, currentId) }
  const msg = `event: queue-update\ndata: ${JSON.stringify(data)}\n\n`
  sseClients = sseClients.filter(c => { try { c.write(msg); return true } catch { return false } })
  sse.broadcast({ _source: 'tts', type: 'tts:queue', ...data })
}

function resolve(key, map) {
  if (map && map[key] !== undefined) return map[key]
  const n = parseInt(key)
  if (!isNaN(n)) return n
  return 0
}

function resolveOutput(item) {
  if (!item.explicitOutput && item.origin && tts2Config.originOutputs) {
    const alias = tts2Config.originOutputs[item.origin]
    if (alias !== undefined) {
      const resolved = resolve(String(alias), tts2Config.outputAliases)
      if (Number.isInteger(resolved) && resolved >= 0) return resolved
    }
  }
  if (Number.isInteger(item.outputIndex) && item.outputIndex >= 0) return item.outputIndex
  return 0
}

function enqueue(text, voiceIndex, outputIndex, origin, explicitOutput, voiceAlias) {
  // Respaldo: si está activo, absolutamente todo usa la voz Sabina (alias "1")
  if (data.config.FORCE_SABINA) {
    voiceIndex = resolve('1', tts2Config.voiceAliases)
    voiceAlias = '1'
  }
  const id = ++msgIdCounter
  queue.push({ id, text, voiceIndex, outputIndex, origin, explicitOutput, voiceAlias })
  broadcastQueue()
  processQueue()
  return id
}

async function processQueue() {
  if (processing || queue.length === 0) return
  processing = true
  const item = queue.shift()
  currentId = item.id
  broadcastQueue()
  eventBus.emit('tts2:speak:start', { origin: item.origin, voiceAlias: item.voiceAlias, text: item.text })
  try {
    try {
      await speakSegmented(item.voiceIndex, resolveOutput(item), buildSegments(item.text), voiceNameForAlias(item.voiceAlias))
    } catch (e) {
      // Fallback: si la voz falla (borrada, motor caido...) se reintenta con
      // otra voz local para no perder el mensaje.
      const fb = VOICE_FALLBACK[item.voiceAlias]
      if (!fb) throw e
      console.error(`[TTS2] Voz ${VOICE_NAMES[item.voiceAlias] || item.voiceAlias} fallo (${e.message}); reintentando con ${VOICE_NAMES[fb] || fb}`)
      sse.broadcast({ _source: 'tts', type: 'tts:log', logType: 'error', message: `Voz ${VOICE_NAMES[item.voiceAlias] || item.voiceAlias} no disponible, usando ${VOICE_NAMES[fb] || fb}`, ts: Date.now() })
      await speakSegmented(resolve(fb, tts2Config.voiceAliases), resolveOutput(item), buildSegments(item.text), voiceNameForAlias(fb))
    }
  } catch (e) {
    console.error('[TTS2] Error speaking:', e.message)
  }
  eventBus.emit('tts2:speak:end', { origin: item.origin, voiceAlias: item.voiceAlias })
  currentId = null
  broadcastQueue()
  processing = false
  processQueue()
}

// ─── Chat handler ──────────────────────────────────────────
let botActive = true

function triggerBonk(isBarrage, user) {
  const url = data.config.KICKBONKS_URL
  const endpoint = isBarrage ? '/api/throw/barrage' : '/api/throw/single'
  const label = isBarrage ? 'ráfaga' : 'simple'
  fetch(`${url}${endpoint}`, { method: 'POST' })
    .then(() => sse.broadcast({ _source: 'tts', type: 'tts:log', logType: 'success', message: `Bonk ${label} de @${user}`, ts: Date.now() }))
    .catch(err => sse.broadcast({ _source: 'tts', type: 'tts:log', logType: 'error', message: `Bonk error: ${err.message}`, ts: Date.now() }))
}

function containsBannedWords(text) {
  const lower = text.toLowerCase()
  return data.bannedWords.some(w => { const c = w.trim().toLowerCase(); return c && lower.includes(c) })
}

function getUserAlias(username) {
  if (!username) return null
  return data.userAliases[username.toLowerCase()] || null
}

function setUserAlias(username, voiceAlias) {
  if (!username || !voiceAlias) return false
  const key = username.toLowerCase()
  data.userAliases[key] = { username, voice: voiceAlias, updatedAt: new Date().toISOString() }
  save()
  eventBus.emit('tts:user_aliases_updated', data.userAliases)
  return true
}

function deleteUserAlias(username) {
  if (!username) return false
  const key = username.toLowerCase()
  if (data.userAliases[key]) {
    delete data.userAliases[key]
    save()
    eventBus.emit('tts:user_aliases_updated', data.userAliases)
    return true
  }
  return false
}

function handleChatMessage(evt) {
  if (!botActive) return
  const { payload } = evt
  const user = payload.sender?.username
  const message = (payload.content || '').trim()
  if (!user || !message) return

  const cmd = message.toLowerCase()
  const COMMAND = data.config.COMMAND || '!sp'

  if (cmd === '!bonk') { triggerBonk(false, user); return }
  if (cmd === '!bonks') { triggerBonk(true, user); return }

  if (cmd === '!voz') {
    const list = CHAT_VOICE_ALIASES
      .filter(k => VOICE_NAMES[k] && !BOT_ONLY_ALIASES.has(k))
      .map(k => `${VOICE_NAMES[k]} (!${VOICE_NAMES[k].toLowerCase()})`)
      .join(', ')
    chat.sendAsBot(`✨ Voces disponibles: ${list}`).catch(() => {})
    return
  }

  if (message.startsWith('!') && !cmd.startsWith(COMMAND)) {
    const key = message.slice(1).trim().toLowerCase()
    const alias = VOICE_BY_NAME[key]
    // Dalia (24) es exclusiva del bot: no se puede asignar desde el chat.
    if (alias && !BOT_ONLY_ALIASES.has(alias)) {
      setUserAlias(user, alias)
      sse.broadcast({ _source: 'tts', type: 'tts:log', logType: 'system', message: `@${user} asignó voz "${VOICE_NAMES[alias]}"`, ts: Date.now() })
    }
    return
  }

  if (!cmd.startsWith(COMMAND)) return

  const text = message.slice(COMMAND.length).trim()
  if (!text.length) return

  let finalAlias = null
  let textToSpeak = text
  const words = text.split(/\s+/)
  const firstWord = words[0].toLowerCase()

  if (tts2Config.voiceAliases[firstWord] !== undefined) {
    finalAlias = firstWord
    textToSpeak = words.slice(1).join(' ').trim()
  }

  if (!finalAlias) {
    const pa = getUserAlias(user)
    if (pa && VOICE_NAMES[pa.voice] && !BOT_ONLY_ALIASES.has(pa.voice)) finalAlias = pa.voice
  }

  if (!finalAlias) finalAlias = DEFAULT_VOICE_ALIAS

  if (!textToSpeak.length) return

  if (containsBannedWords(textToSpeak)) {
    sse.broadcast({ _source: 'tts', type: 'tts:log', logType: 'error', message: `@${user} mensaje bloqueado (palabras prohibidas)`, ts: Date.now() })
    return
  }

  const maxLen = data.config.MAX_TEXT_LENGTH
  if (maxLen && textToSpeak.length > maxLen) {
    textToSpeak = textToSpeak.slice(0, maxLen) + '...'
  }

  const clean = textToSpeak
    .replace(/\[emote:\d+:[^\]]+\]/g, '')
    .replace(VOICE_MARKER_RE, '')   // el chat no puede cambiar la voz del bot
    .trim()
  if (clean.length) {
    const vi = resolve(finalAlias, tts2Config.voiceAliases)
    sse.broadcast({ _source: 'tts', type: 'tts:log', logType: 'chat_tts', message: `@${user}: ${clean}`, ts: Date.now() })
    enqueue(clean, vi, 0, 'chat', false, finalAlias)
  }
}

// ─── Listen for tts2:speak events (from vtuber-ai, etc.) ──
eventBus.on('tts2:speak', ({ text, voice, origin }) => {
  if (!botActive || !text) return
  const voiceAlias = String(voice || '24')
  const vi = resolve(voiceAlias, tts2Config.voiceAliases)
  // No forzamos salida: dejamos que resolveOutput() aplique originOutputs según el
  // origen (chat, bot, ...) para que cada uno respete su dispositivo configurado.
  enqueue(text, vi, 0, origin || 'bot', false, voiceAlias)
})

eventBus.on('chat.message.sent', handleChatMessage)

eventBus.on('tts:request_status', () => {
  sse.broadcast({ _source: 'tts', type: 'tts:status', botActive, voices: Object.keys(tts2Config.voiceAliases).length })
})

eventBus.on('tts:user_aliases_updated', (aliases) => {
  sse.broadcast({ _source: 'tts', type: 'tts:user_aliases', userAliases: aliases })
})

eventBus.on('tts:config_updated', () => {
  // Config reloaded, nothing to re-init
})

// ─── HTTP handlers ─────────────────────────────────────────
async function handleGetVoices(req, res) {
  try {
    const voices = await runPS(`$v = New-Object -ComObject SAPI.SpVoice; if ($v.GetVoices().Count -gt 0) { 0..($v.GetVoices().Count-1) | % { '{0}||{1}' -f $_, $v.GetVoices().Item($_).GetDescription() } }`)
    const list = voices.map(v => { const [idx, ...name] = v.split('||'); return { index: parseInt(idx), name: name.join('||') } })
    res.json(list)
  } catch (e) { res.status(500).json({ error: e.message }) }
}

async function handleGetOutputs(req, res) {
  try {
    const outputs = await runPS(`$v = New-Object -ComObject SAPI.SpVoice; if ($v.GetAudioOutputs().Count -gt 0) { 0..($v.GetAudioOutputs().Count-1) | % { '{0}||{1}' -f $_, $v.GetAudioOutputs().Item($_).GetDescription() } }`)
    const list = outputs.map(o => { const [idx, ...name] = o.split('||'); return { index: parseInt(idx), name: name.join('||') } })
    res.json(list)
  } catch (e) { res.status(500).json({ error: e.message }) }
}

// Comprueba que cada voz configurada existe realmente en SAPI (por nombre
// exacto). No habla: solo enumera, para que sea rapido y no ensucie la cola.
async function handleVoiceHealth(req, res) {
  try {
    const raw = await runPS(`$v = New-Object -ComObject SAPI.SpVoice; $vs = $v.GetVoices(); for ($i = 0; $i -lt $vs.Count; $i++) { $vs.Item($i).GetDescription() }`)
    const installed = raw.map(s => s.trim())
    const voices = Object.entries(VOICE_NAMES).map(([alias, name]) => {
      const desc = VOICE_SAPI_DESCRIPTION[alias] || null
      const ok = desc ? installed.includes(desc) : false
      return { alias, name, description: desc, ok, botOnly: BOT_ONLY_ALIASES.has(alias), fallback: VOICE_FALLBACK[alias] ? VOICE_NAMES[VOICE_FALLBACK[alias]] : null }
    })
    res.json({
      ok: voices.every(v => v.ok),
      chatVoices: CHAT_VOICE_ALIASES,
      defaultVoice: DEFAULT_VOICE_ALIAS,
      voices,
      installed
    })
  } catch (e) { res.status(500).json({ error: e.message }) }
}

function handleGetConfig(req, res) {
  res.json({
    config: {
      COMMAND: data.config.COMMAND,
      MAX_TEXT_LENGTH: data.config.MAX_TEXT_LENGTH,
      KICKBONKS_URL: data.config.KICKBONKS_URL,
      FORCE_SABINA: !!data.config.FORCE_SABINA,
      voiceAliases: tts2Config.voiceAliases,
      outputAliases: tts2Config.outputAliases,
      originOutputs: tts2Config.originOutputs,
      VOICE_NAMES,
      VOICE_SAPI_DESCRIPTION,
      chatVoiceAliases: CHAT_VOICE_ALIASES,
      defaultVoiceAlias: DEFAULT_VOICE_ALIAS,
      botOnlyAliases: [...BOT_ONLY_ALIASES]
    },
    bannedWords: data.bannedWords
  })
}

function handleSaveConfig(req, res) {
  if (req.body.config) {
    if (req.body.config.COMMAND) data.config.COMMAND = req.body.config.COMMAND
    if (req.body.config.MAX_TEXT_LENGTH != null) data.config.MAX_TEXT_LENGTH = req.body.config.MAX_TEXT_LENGTH
    if (req.body.config.KICKBONKS_URL != null) data.config.KICKBONKS_URL = req.body.config.KICKBONKS_URL
    if (req.body.config.FORCE_SABINA != null) data.config.FORCE_SABINA = !!req.body.config.FORCE_SABINA
    if (req.body.config.originOutputs) {
      tts2Config.originOutputs = req.body.config.originOutputs
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(tts2Config, null, 2), 'utf-8')
    }
    if (req.body.config.outputAliases) {
      tts2Config.outputAliases = req.body.config.outputAliases
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(tts2Config, null, 2), 'utf-8')
    }
  }
  if (req.body.bannedWords && Array.isArray(req.body.bannedWords)) {
    data.bannedWords = req.body.bannedWords
  }
  save()
  eventBus.emit('tts:config_updated', { config: data.config, bannedWords: data.bannedWords })
  res.json({ ok: true })
}

function handleGetUserAliases(req, res) {
  res.json({ userAliases: data.userAliases })
}

function handleDeleteUserAlias(req, res) {
  deleteUserAlias(req.body.username)
  res.json({ ok: true })
}

function handleToggleBot(req, res) {
  botActive = !!req.body.active
  sse.broadcast({ _source: 'tts', type: 'tts:log', logType: 'system', message: botActive ? 'TTS activado' : 'TTS desactivado', ts: Date.now() })
  sse.broadcast({ _source: 'tts', type: 'tts:status', botActive, voices: Object.keys(tts2Config.voiceAliases).length })
  res.json({ ok: true, botActive })
}

function handleGetStatus(req, res) {
  res.json({ botActive, queueSize: queue.length, speaking: currentId !== null })
}

async function handleSpeakNow(req, res) {
  const { text, voice, output, origin } = req.body
  if (!text) return res.status(400).json({ error: 'text required' })
  const alias = String(voice ?? DEFAULT_VOICE_ALIAS)
  let vi = resolve(alias, tts2Config.voiceAliases)
  // Si no se especifica `output`, respetamos originOutputs según el origen.
  const hasOutput = output !== undefined
  let oi = hasOutput ? resolve(output, tts2Config.outputAliases) : resolveOutput({ explicitOutput: false, origin, outputIndex: 0 })
  if (!Number.isInteger(oi) || oi < 0) oi = 0
  let voiceKey = alias
  // Respaldo: si está activo, todo usa Sabina
  if (data.config.FORCE_SABINA) { voiceKey = '1'; vi = resolve('1', tts2Config.voiceAliases) }
  speakSegmented(vi, oi, buildSegments(text), voiceNameForAlias(voiceKey))
    .catch(e => console.error('[TTS2] speak-now error:', e.message))
  res.json({ ok: true })
}

async function handleSpeakQueue(req, res) {
  const { text, voice, output, origin } = req.body
  if (!text) return res.status(400).json({ error: 'text required' })
  const alias = String(voice ?? DEFAULT_VOICE_ALIAS)
  const vi = resolve(alias, tts2Config.voiceAliases)
  const hasOutput = output !== undefined
  const oi = hasOutput ? resolve(output, tts2Config.outputAliases) : 0
  // Usuarios del chat: nunca Dalia (voz exclusiva del bot), aunque la pidan.
  if (origin !== 'bot' && BOT_ONLY_ALIASES.has(alias)) {
    const id = enqueue(text, resolve(DEFAULT_VOICE_ALIAS, tts2Config.voiceAliases), oi, origin || 'chat', hasOutput, DEFAULT_VOICE_ALIAS)
    return res.json({ id, voiceDowngraded: DEFAULT_VOICE_ALIAS })
  }
  const id = enqueue(text, vi, oi, origin || 'chat', hasOutput, alias)
  res.json({ id })
}

function handleGetQueue(req, res) {
  res.json({ queue: qState(queue, currentId), currentId })
}

function handleClearQueue(req, res) {
  queue = []
  broadcastQueue()
  res.json({ ok: true })
}

function handleGetSpeakerStatus(req, res) {
  // ponytail: legacy endpoint for frontend that expects speakerbot status
  res.json({ botActive, speakerbotActive: false })
}

// ─── SSE for TTS2 queue ────────────────────────────────────
function handleSSE(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  })
  sseClients.push(res)
  req.on('close', () => { sseClients = sseClients.filter(c => c !== res) })
}

// ─── Init ──────────────────────────────────────────────────
function init() {
  console.log('[TTS2] Módulo TTS2 cargado ✅')
  sse.broadcast({ _source: 'tts', type: 'tts:status', botActive, voices: Object.keys(tts2Config.voiceAliases).length })
}

sse.broadcast({ _source: 'tts', type: 'tts:log', logType: 'system', message: 'Módulo TTS2 cargado', ts: Date.now() })

module.exports = {
  init,
  handleGetConfig, handleSaveConfig,
  handleGetUserAliases, handleDeleteUserAlias,
  handleToggleBot, handleGetStatus,
  handleGetVoices, handleGetOutputs, handleVoiceHealth,
  handleSpeakNow, handleSpeakQueue,
  handleGetQueue, handleClearQueue,
  handleGetSpeakerStatus,
  handleSSE,
  enqueue, resolve,
  // Diagnostico: deja ver que voz y que script PowerShell generaria el backend
  // sin reproducir audio (util para "Grim suena con otra voz").
  _debug: {
    voiceNames: VOICE_NAMES,
    sapiDescription: VOICE_SAPI_DESCRIPTION,
    botOnly: [...BOT_ONLY_ALIASES],
    fallback: VOICE_FALLBACK,
    chatVoiceAliases: CHAT_VOICE_ALIASES,
    defaultVoice: DEFAULT_VOICE_ALIAS,
    buildSegments,
    buildScript: (text, alias) => speakSegmented(resolve(alias, tts2Config.voiceAliases), 0, buildSegments(text), voiceNameForAlias(alias), { dryRun: true })
  }
}
