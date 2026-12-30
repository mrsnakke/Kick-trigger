const crypto = require('crypto')
const config = require('../lib/config')
const eventBus = require('../lib/event-bus')
const state = require('../lib/state')
const sse = require('./sse')

// Fallback: se refresca al arrancar, cada 24h y ante una firma inválida.
let kickPublicKey = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0C0tthITvk/EjIxCGCko
YrxM7eqP4GDnUyP4BnfgJ9yaHqniNfraxTKeRv7TGkOOZviow2zcx/YP9waURfHd
cZOHU+EKA3lSFdMpezLiDGaym+FxR0iXAFZXE9VBdCCOyBeK81/m3mGScGVBNumt
6pGCZYU9DCn5oqnC6RC5pUnlHnJp+TOXW6z8Silr4Y81a/66b0FAJ6EGUVXmXXgP
FXQRTmJcLM4EgCXfNXLwExzr2MtowBwp5PYD6Usl7uZcnMIPutPdXJ0JnvqrztFC
QTvrGMxzKLKLcKQTG159jfHGJ4wKSeenvwXN8jaVJAtW7wRAooRRT8Kho7Axe8jp
qQIDAQAB
-----END PUBLIC KEY-----`

const KEY_REFRESH_MS = 24 * 60 * 60 * 1000
const KEY_RETRY_MS = 10 * 1000
let lastKeyRefreshAt = 0

async function fetchPublicKey({ force = false, silent = false } = {}) {
  const now = Date.now()
  // Evita que un endpoint público pueda disparar fetches continuos a Kick.
  if (force && lastKeyRefreshAt && now - lastKeyRefreshAt < KEY_RETRY_MS) return false

  try {
    const resp = await fetch('https://api.kick.com/public/v1/public-key', {
      signal: AbortSignal.timeout(10000)
    })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const json = await resp.json()
    const pk = json.data?.public_key
    if (typeof pk !== 'string' || !pk.includes('BEGIN PUBLIC KEY')) throw new Error('PEM inválido')
    crypto.createPublicKey(pk) // valida que sea un PEM RSA parseable
    kickPublicKey = pk
    lastKeyRefreshAt = Date.now()
    if (!silent) console.log('[PK] Clave pública actualizada')
    return true
  } catch (err) {
    if (!silent) console.warn('[PK] Usando clave hardcodeada:', err.message)
    return false
  }
}

// Kick puede rotar la clave sin avisar: refrescar también de forma periódica.
setInterval(() => fetchPublicKey({ silent: true }), KEY_REFRESH_MS).unref()

const processedIds = new Set()

function verifySignature(msgId, ts, rawBody, sig) {
  const v = crypto.createVerify('sha256')
  v.update(`${msgId}.${ts}.${rawBody}`)
  return v.verify(kickPublicKey, sig, 'base64')
}

async function handle(req, res) {
  console.log('[WH]', req.method, 'desde', req.ip, 'type:', req.headers['kick-event-type'] || '(ninguno)')
  if (req.method === 'GET') {
    console.log('[WH] GET de verificación recibido, respondiendo 200')
    return res.status(200).send('OK')
  }
  if (req.method !== 'POST') return res.status(405).send('Method not allowed')

  const sig = req.headers['kick-event-signature']
  const msgId = req.headers['kick-event-message-id']
  const ts = req.headers['kick-event-message-timestamp']
  const evType = req.headers['kick-event-type']

  console.log('[WH] sig:', !!sig, 'msgId:', !!msgId, 'ts:', !!ts)

  if (!sig || !msgId || !ts) {
    console.log('[WH] FALTAN cabeceras')
    return res.status(401).send('Cabeceras faltantes')
  }

  const tsDiff = Math.abs(Date.now() - new Date(ts).getTime())
  if (tsDiff > 300000) {
    console.log('[WH] TIMESTAMP fuera de ventana:', tsDiff)
    return res.status(401).send('Timestamp fuera de ventana')
  }
  console.log('[WH] timestamp OK, diff:', tsDiff)

  const rawBody = req.rawBody ? req.rawBody.toString('utf8') : ''
  console.log('[WH] rawBody length:', rawBody.length, 'rawBody:', rawBody.slice(0, 100))

  let valid = false
  try {
    valid = verifySignature(msgId, ts, rawBody, sig)
    // Si falló por rotación de clave, refrescar y reintentar este mismo request.
    if (!valid && await fetchPublicKey({ force: true, silent: true })) {
      valid = verifySignature(msgId, ts, rawBody, sig)
    }
  } catch (err) {
    console.log('[WH] Error verificación:', err.message)
    return res.status(500).send('Error verificación')
  }

  if (!valid) {
    console.log('[WH] FIRMA INVÁLIDA')
    return res.status(401).send('Firma inválida')
  }

  // Dedup SOLO de eventos válidos: si se marcara antes de verificar, un
  // reintento tras una firma inválida se descartaría como "Duplicado" durante
  // 10 minutos y el mensaje aparecería con mucho delay.
  if (processedIds.has(msgId)) {
    console.log('[WH] DUPLICADO')
    return res.status(200).send('Duplicado')
  }
  processedIds.add(msgId)
  setTimeout(() => processedIds.delete(msgId), config.TEN_MINUTES).unref()

  console.log('[WH] EVENTO VÁLIDO:', evType)
  state.eventsCounter++

  // Emitir al bus de eventos interno para triggers, forwarders, etc.
  eventBus.emit(evType, { payload: req.body, ts })

  // Notificar al frontend via SSE
  sse.broadcast({ type: 'event', eventType: evType, payload: req.body, ts })

  res.status(200).send('OK')
}

module.exports = { handle, fetchPublicKey }
