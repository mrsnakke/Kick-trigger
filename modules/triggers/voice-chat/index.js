const path = require('path')
const fs = require('fs')
const http = require('http')
const { spawn } = require('child_process')
const express = require('express')
const sse = require('../../sse')
const vtuber = require('../vtuber-ai')

// Voice Chat = servidor Python VOz (Whisper) + proxy en el backend Node.
// Importante: NO arranca solo. Se enciende a mano desde la pestaña Voz del
// dashboard y se apaga cuando el streamer ya no lo necesita.
const VOZ_ROOT = path.join(__dirname, '..', 'VOz')
const VOZ_PORT = Number(process.env.VOICE_CHAT_PORT || 8000)
const VOZ_URL = `http://127.0.0.1:${VOZ_PORT}`
const VOZ_LOG = path.join(__dirname, '..', '..', '..', 'logs', 'voz.log')

let child = null
let logFd = null
let starting = false
let stopping = false
let lastError = null
let readyTimer = null

// -- Hotkey global '+' (solo mientras Voice Chat está encendido) --
let hotkeyTimer = null
let hotkeyWasDown = false
let hotkeyUnavailable = false

function probe(timeout = 2000) {
  return new Promise((resolve) => {
    let done = false
    const finish = (value) => {
      if (done) return
      done = true
      resolve(value)
    }
    const req = http.get(`${VOZ_URL}/`, { timeout }, (res) => {
      res.resume()
      finish(true)
    })
    req.on('error', () => finish(false))
    req.on('timeout', () => { req.destroy(); finish(false) })
  })
}

function managedProcess() {
  return !!(child && child.exitCode === null)
}

function closeLog() {
  if (logFd !== null) {
    try { fs.closeSync(logFd) } catch {}
    logFd = null
  }
}

function clearReadyTimer() {
  if (readyTimer) {
    clearTimeout(readyTimer)
    readyTimer = null
  }
}

function sendHotkey(event) {
  sse.broadcast({ type: 'voice-recording', _source: 'voice-chat', direction: event })
  const req = http.request(`${VOZ_URL}/hotkey`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    timeout: 2000,
  })
  req.on('error', () => {})
  req.end(JSON.stringify({ event }))
}

function stopHotkey() {
  if (hotkeyTimer) {
    clearTimeout(hotkeyTimer)
    hotkeyTimer = null
  }
  hotkeyWasDown = false
}

function ensureHotkey() {
  if (hotkeyTimer || hotkeyUnavailable) return
  try {
    const koffi = require('koffi')
    const user32 = koffi.load('user32.dll')
    const GetAsyncKeyState = user32.func('short GetAsyncKeyState(int vKey)')
    const VK_OEM_PLUS = 0xBB
    const VK_ADD = 0x6B

    const poll = () => {
      hotkeyTimer = null
      let down = false
      try {
        down = !!(GetAsyncKeyState(VK_OEM_PLUS) & 0x8000) || !!(GetAsyncKeyState(VK_ADD) & 0x8000)
      } catch {
        hotkeyUnavailable = true
        return
      }
      if (down && !hotkeyWasDown) {
        hotkeyWasDown = true
        sendHotkey('start')
      } else if (!down && hotkeyWasDown) {
        hotkeyWasDown = false
        sendHotkey('stop')
      }
      hotkeyTimer = setTimeout(poll, 50)
    }

    hotkeyWasDown = false
    poll()
    console.log('[VOZ] Hotkey global + activo (GetAsyncKeyState)')
  } catch (e) {
    hotkeyUnavailable = true
    console.warn('[VOZ] No se pudo activar hotkey global:', e.message)
  }
}

// Cuando Python termina de cargar Whisper, activamos el hotkey. Mientras carga,
// el hotkey queda apagado para no grabar audio que después no se puede procesar.
function watchReadiness(proc) {
  clearReadyTimer()
  const tick = async () => {
    readyTimer = null
    if (stopping || child !== proc || proc.exitCode !== null) return
    if (await probe()) {
      if (stopping || child !== proc || proc.exitCode !== null) return
      starting = false
      console.log(`[VOZ] Voice Chat listo en :${VOZ_PORT}`)
      ensureHotkey()
      sse.broadcast({ type: 'voice-chat:status', _source: 'voice-chat', running: true, starting: false, managed: true, port: VOZ_PORT })
      return
    }
    readyTimer = setTimeout(tick, 1000)
  }
  tick()
}

function handleExit(proc, code, signal) {
  if (child !== proc) return
  child = null
  starting = false
  clearReadyTimer()
  stopHotkey()
  closeLog()
  const intentional = stopping
  stopping = false
  if (intentional) {
    console.log('[VOZ] Voice Chat detenido')
    sse.broadcast({ type: 'voice-chat:status', _source: 'voice-chat', running: false, starting: false, managed: false, port: VOZ_PORT })
    return
  }
  lastError = `El proceso Python terminó (code ${code ?? 'null'}${signal ? `, ${signal}` : ''}). Revisá logs/voz.log.`
  console.error(`[VOZ] ${lastError}`)
  sse.broadcast({ type: 'voice-chat:status', _source: 'voice-chat', running: false, starting: false, managed: false, port: VOZ_PORT, error: lastError })
}

function requestShutdown(timeout = 2000) {
  return new Promise((resolve) => {
    const req = http.request(`${VOZ_URL}/shutdown`, { method: 'POST', timeout }, (res) => {
      res.resume()
      res.on('end', () => resolve(res.statusCode >= 200 && res.statusCode < 300))
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
    req.end()
  })
}

async function waitOffline(maxMs = 5000) {
  const deadline = Date.now() + maxMs
  while (Date.now() < deadline) {
    if (!(await probe(1000))) return true
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return !(await probe(1000))
}

function killProcess(proc) {
  return new Promise((resolve) => {
    if (!proc || proc.exitCode !== null) return resolve()
    let done = false
    const finish = () => {
      if (done) return
      done = true
      clearTimeout(hardTimeout)
      resolve()
    }
    proc.once('exit', finish)

    if (process.platform === 'win32') {
      // taskkill /T mata también cualquier hijo que haya lanzado uvicorn.
      const tk = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      })
      tk.on('error', () => { try { proc.kill() } catch {} })
    } else {
      try { proc.kill('SIGTERM') } catch {}
    }

    const hardTimeout = setTimeout(() => {
      try { proc.kill('SIGKILL') } catch {}
      finish()
    }, 5000)
  })
}

async function start() {
  if (stopping) {
    return { ok: false, running: false, starting: false, managed: false, port: VOZ_PORT, error: 'Voice Chat se está deteniendo; esperá un momento.' }
  }
  if (await probe()) {
    lastError = null
    starting = false
    ensureHotkey()
    return { ok: true, running: true, starting: false, managed: managedProcess(), port: VOZ_PORT, pid: child?.pid || null }
  }

  if (managedProcess()) {
    return { ok: true, running: false, starting: true, managed: true, port: VOZ_PORT, pid: child.pid }
  }

  lastError = null
  const venvPy = path.join(VOZ_ROOT, 'venv', 'Scripts', 'python.exe')
  const py = process.env.VOICE_CHAT_PYTHON || (fs.existsSync(venvPy) ? venvPy : 'python')
  let vozOut = 'ignore'
  try {
    fs.mkdirSync(path.dirname(VOZ_LOG), { recursive: true })
    logFd = fs.openSync(VOZ_LOG, 'a')
    vozOut = logFd
  } catch {
    logFd = null
  }

  console.log(`[VOZ] Iniciando Voice Chat manualmente en :${VOZ_PORT}`)

  let proc
  try {
    proc = spawn(py, ['-m', 'uvicorn', 'server:app', '--host', '127.0.0.1', '--port', String(VOZ_PORT)], {
      cwd: VOZ_ROOT,
      windowsHide: true,
      stdio: ['ignore', vozOut, vozOut],
      env: { ...process.env, PYTHONUNBUFFERED: '1' },
    })
  } catch (e) {
    closeLog()
    lastError = `No se pudo iniciar Python: ${e.message}`
    console.error(`[VOZ] ${lastError}`)
    return { ok: false, running: false, starting: false, managed: false, port: VOZ_PORT, error: lastError }
  }

  child = proc
  starting = true
  proc.once('error', (err) => {
    if (child !== proc) return
    child = null
    starting = false
    clearReadyTimer()
    stopHotkey()
    closeLog()
    lastError = `No se pudo iniciar Python: ${err.message}`
    console.error(`[VOZ] ${lastError}`)
  })
  proc.once('exit', (code, signal) => handleExit(proc, code, signal))

  watchReadiness(proc)
  return { ok: true, running: false, starting: true, managed: true, port: VOZ_PORT, pid: proc.pid }
}

async function stop() {
  stopHotkey()
  clearReadyTimer()

  const proc = managedProcess() ? child : null
  if (proc) stopping = true

  if (await probe()) {
    console.log('[VOZ] Deteniendo Voice Chat...')
    const asked = await requestShutdown()
    if (asked) await waitOffline(5000)
  }

  // Si el cierre limpio no alcanzó (o el Python es viejo y no tiene /shutdown),
  // forzamos el proceso que arrancó este backend.
  if (proc && child === proc) await killProcess(proc)

  const stillRunning = await probe(1000)
  if (proc) stopping = false
  if (stillRunning) {
    return {
      ok: false,
      running: true,
      starting: false,
      managed: managedProcess(),
      port: VOZ_PORT,
      error: 'No se pudo detener el servidor VOz. Probá cerrarlo desde su consola o con start.bat.',
    }
  }

  return { ok: true, running: false, starting: false, managed: false, port: VOZ_PORT }
}

async function getStatus() {
  const running = await probe()
  const managed = managedProcess()
  if (running && !stopping) {
    starting = false
    lastError = null
    ensureHotkey()
  }
  return {
    ok: true,
    running,
    starting: !running && managed,
    managed: running ? managed : false,
    port: VOZ_PORT,
    pid: managed ? child.pid : null,
    lastError: running ? null : lastError,
  }
}

async function init() {
  // Nunca arranca Python acá. Solo se engancha si el usuario ya lo tenía abierto.
  if (await probe()) {
    console.log(`[VOZ] Detectado servidor VOz ya corriendo en :${VOZ_PORT}; se activa el hotkey`)
    ensureHotkey()
  } else {
    console.log('[VOZ] Voice Chat apagado (se inicia manualmente desde la pestaña Voz)')
  }
}

async function handleAsk(req, res) {
  const { text } = req.body || {}
  if (!text || typeof text !== 'string') return res.status(400).json({ ok: false, error: 'text requerido' })
  console.log('[VOICE-CHAT] Voz recibida:', text.slice(0, 80))
  sse.broadcast({ type: 'voice-chat', _source: 'voice-chat', direction: 'user', content: text })
  try {
    const result = await vtuber.processMessage('Streamowner', text, true, null, true)
    if (result.error) return res.status(500).json({ ok: false, error: result.error })
    sse.broadcast({ type: 'voice-chat', _source: 'voice-chat', direction: 'bot', content: result.text })
    res.json({ ok: true, text: result.text })
  } catch (err) {
    console.error('[VOICE-CHAT] Error:', err.message)
    res.status(500).json({ ok: false, error: err.message })
  }
}

function handleRecording(req, res) {
  const proxyReq = http.request(`${VOZ_URL}/ask`, {
    method: 'POST',
    headers: {
      'content-type': req.headers['content-type'],
      'content-length': req.headers['content-length'],
    },
    timeout: 30000,
  }, (proxyRes) => {
    let body = ''
    proxyRes.on('data', (c) => { body += c })
    proxyRes.on('end', () => {
      res.status(proxyRes.statusCode).set('Content-Type', 'application/json').end(body)
    })
  })
  proxyReq.on('error', (e) => {
    console.error('[VOZ] Proxy error:', e.message)
    res.status(502).json({ error: e.message })
  })
  req.pipe(proxyReq)
}

const router = express.Router()

router.get('/status', async (_req, res) => {
  try {
    res.json(await getStatus())
  } catch (e) {
    res.json({ ok: true, running: false, starting: false, managed: false, port: VOZ_PORT, error: e.message })
  }
})

router.post('/start', async (_req, res) => {
  try {
    res.json(await start())
  } catch (e) {
    res.status(500).json({ ok: false, running: false, starting: false, managed: false, port: VOZ_PORT, error: e.message })
  }
})

router.post('/stop', async (_req, res) => {
  try {
    const data = await stop()
    res.status(data.ok ? 200 : 409).json(data)
  } catch (e) {
    res.status(500).json({ ok: false, running: false, starting: false, managed: false, port: VOZ_PORT, error: e.message })
  }
})

router.post('/ask', express.json(), handleAsk)
router.post('/ask-recording', handleRecording)

process.on('exit', () => {
  stopHotkey()
  clearReadyTimer()
  if (child) {
    try { child.kill() } catch {}
  }
  closeLog()
})

module.exports = { router, init, start, stop, getStatus }
