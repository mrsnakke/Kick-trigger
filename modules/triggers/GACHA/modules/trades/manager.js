// ponytail: trades — swap/gift, short refs, one pending per pair, 24h expiry
const crypto = require('crypto')
const store = require('../data/store')

const TRADE_TTL_MS = 24 * 60 * 60 * 1000
const TRADE_RARITY = '5_star'
const RARITIES = ['5_star', '4_star', '3_star']

function normChar(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase()
}

// Devuelve el nombre canónico del inventario (respeta mayúsculas), no lo escrito.
function findCharInInventory(userId, charName) {
  const u = store.state.inventories[userId]
  if (!u) return null
  const wanted = normChar(charName)
  if (!wanted) return null
  for (const r of RARITIES) {
    const name = (u[r] || []).find(n => normChar(n) === wanted)
    if (name) return { name, rarity: r }
  }
  return null
}

function removeChar(userId, charName) {
  const u = store.state.inventories[userId]
  if (!u) return false
  const wanted = normChar(charName)
  for (const r of RARITIES) {
    const idx = (u[r] || []).findIndex(n => normChar(n) === wanted)
    if (idx !== -1) { u[r].splice(idx, 1); return true }
  }
  return false
}

function addChar(userId, charName, rarity) {
  const u = store.getUser(userId)
  const key = store.normalizeRarity(rarity)
  if (!u[key]) u[key] = []
  if (!u[key].includes(charName)) u[key].push(charName)
}

// ─── normalización de trades viejos (characterName → swap/gift) ───

function normalizeTrade(t) {
  if (!t) return false
  let changed = false
  if (!t.shortId) { t.shortId = String(t.id || '').slice(0, 8); changed = true }
  if (!t.type) { t.type = t.receivingCharacter ? 'swap' : 'gift'; changed = true }
  if (t.type === 'swap' && !t.receivingCharacter) { t.type = 'gift'; changed = true }
  if (!t.expiresAt) {
    const base = new Date(t.createdAt || 0).getTime()
    const created = Number.isFinite(base) && base > 0 ? base : Date.now()
    t.expiresAt = new Date(created + TRADE_TTL_MS).toISOString()
    changed = true
  }
  return changed
}

function normalizeAll() {
  let changed = false
  for (const t of Object.values(store.state.trades)) {
    if (normalizeTrade(t)) changed = true
  }
  return changed
}

function isExpired(t) {
  const at = new Date(t.expiresAt || 0).getTime()
  return Number.isFinite(at) && at > 0 && at <= Date.now()
}

function expireTrades() {
  let changed = false
  for (const t of Object.values(store.state.trades)) {
    if (t.status === 'pending' && isExpired(t)) {
      t.status = 'expired'
      changed = true
      console.log('[TRADE] Expired', t.shortId || t.id)
    }
  }
  return changed
}

// ─── referencias: UUID completo, prefijo corto (#abc123) o id corto ───

function makeShortId(id) {
  const used = new Set(Object.values(store.state.trades).map(t => t.shortId).filter(Boolean))
  let len = 8
  let s = String(id).slice(0, len)
  while (used.has(s) && len < String(id).length) { len += 2; s = String(id).slice(0, len) }
  return s
}

function findTradeByRef(ref) {
  const raw = String(ref || '').trim().replace(/^#/, '').toLowerCase()
  if (!raw) return null
  const all = Object.values(store.state.trades)
  const exact = all.find(t => String(t.id).toLowerCase() === raw)
  if (exact) return exact
  const hits = all.filter(t => String(t.id).toLowerCase().startsWith(raw))
  if (hits.length === 1) return hits[0]
  const pending = hits.filter(t => t.status === 'pending')
  return pending.length === 1 ? pending[0] : null
}

// ─── creación ───

function display(name) {
  return String(name || '').replace(/^@/, '')
}

async function createTrade(offeringId, offeringName, receivingId, receivingName, charName, receivingCharName) {
  expireTrades()
  const from = String(offeringId)
  const to = String(receivingId)
  if (!from || !to) throw new Error('Trade inválido: faltan usuarios.')
  if (from === to) throw new Error('No puedes tradear contigo mismo.')

  const offerOwned = findCharInInventory(from, charName)
  if (!offerOwned) throw new Error(`No tienes el personaje ${charName} en tu inventario.`)
  if (offerOwned.rarity !== TRADE_RARITY) throw new Error('Solo se pueden intercambiar personajes de 5⭐.')

  const isGift = !receivingCharName
  let recvOwned = null
  if (!isGift) {
    recvOwned = findCharInInventory(to, receivingCharName)
    if (!recvOwned) throw new Error(`@${display(receivingName)} no tiene el personaje ${receivingCharName}.`)
    if (recvOwned.rarity !== TRADE_RARITY) throw new Error('Solo se pueden intercambiar personajes de 5⭐.')
  }

  // Evita que una carta se "evapore": addChar deduplica, así que si el receptor
  // ya tiene la carta, se perdería al quitársela al emisor.
  if (findCharInInventory(to, offerOwned.name)) {
    throw new Error(`@${display(receivingName)} ya tiene ${offerOwned.name}.`)
  }
  if (recvOwned && findCharInInventory(from, recvOwned.name)) {
    throw new Error(`Ya tienes ${recvOwned.name}.`)
  }

  const dup = Object.values(store.state.trades).find(t =>
    t.status === 'pending' && (
      (String(t.offeringId) === from && String(t.receivingId) === to) ||
      (String(t.offeringId) === to && String(t.receivingId) === from)
    )
  )
  if (dup) throw new Error('Ya hay un trade pendiente entre ustedes. Usa !trades para verlo.')

  const id = crypto.randomUUID()
  const now = Date.now()
  const trade = {
    id,
    shortId: makeShortId(id),
    type: isGift ? 'gift' : 'swap',
    status: 'pending',
    offeringId: from,
    offeringName,
    receivingId: to,
    receivingName,
    characterName: offerOwned.name,
    receivingCharacter: recvOwned ? recvOwned.name : null,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + TRADE_TTL_MS).toISOString(),
  }
  store.state.trades[id] = trade
  await store.saveTrades()
  console.log('[TRADE]', trade.shortId, trade.type, offeringName, '->', receivingName,
    '(' + trade.characterName + (trade.receivingCharacter ? ' <-> ' + trade.receivingCharacter : '') + ')')
  return trade
}

// ─── aceptar (swap atómico con rollback) ───

const accepting = new Set()

async function acceptTrade(tradeRef, acceptingId) {
  const t = findTradeByRef(tradeRef)
  if (!t) throw new Error('Trade no existe.')
  if (t.status !== 'pending') throw new Error('Trade ya no está pendiente.')
  if (String(t.receivingId) !== String(acceptingId)) throw new Error('No puedes aceptar un trade que no es para ti.')
  if (isExpired(t)) {
    t.status = 'expired'
    await store.saveTrades()
    throw new Error('El trade expiró.')
  }
  if (accepting.has(t.id)) throw new Error('Ese trade se está procesando; espera un momento.')
  accepting.add(t.id)

  const cancelAsStale = () => {
    t.status = 'cancelled'
    return store.saveTrades()
  }

  try {
    const offerOwned = findCharInInventory(t.offeringId, t.characterName)
    if (!offerOwned) {
      await cancelAsStale()
      throw new Error(`@${t.offeringName} ya no tiene ${t.characterName}. Trade cancelado.`)
    }

    let recvOwned = null
    if (t.type === 'swap') {
      recvOwned = findCharInInventory(t.receivingId, t.receivingCharacter)
      if (!recvOwned) {
        await cancelAsStale()
        throw new Error(`Ya no tienes ${t.receivingCharacter}. Trade cancelado.`)
      }
    }

    if (findCharInInventory(t.receivingId, offerOwned.name)) {
      await cancelAsStale()
      throw new Error(`@${t.receivingName} ya tiene ${offerOwned.name}. Trade cancelado.`)
    }
    if (recvOwned && findCharInInventory(t.offeringId, recvOwned.name)) {
      await cancelAsStale()
      throw new Error(`@${t.offeringName} ya tiene ${recvOwned.name}. Trade cancelado.`)
    }

    // Transferencia: quitar al emisor → dar al receptor → (swap) quitar al receptor → dar al emisor.
    if (!removeChar(t.offeringId, offerOwned.name)) {
      await cancelAsStale()
      throw new Error(`No se pudo quitar ${offerOwned.name} del inventario de @${t.offeringName}.`)
    }
    addChar(t.receivingId, offerOwned.name, offerOwned.rarity)

    if (recvOwned) {
      if (!removeChar(t.receivingId, recvOwned.name)) {
        // rollback de la primera mitad
        removeChar(t.receivingId, offerOwned.name)
        addChar(t.offeringId, offerOwned.name, offerOwned.rarity)
        throw new Error(`No se pudo quitar ${recvOwned.name} del inventario de @${t.receivingName}.`)
      }
      addChar(t.offeringId, recvOwned.name, recvOwned.rarity)
    }

    t.status = 'accepted'
    t.completedAt = new Date().toISOString()
    store.state.tradeHistory.push({ ...t })
    await store.saveInventories()
    await store.saveTrades()
    await store.saveTradeHistory()
    console.log('[TRADE]', t.shortId, 'accepted (' + t.type + ')')
    return t
  } finally {
    accepting.delete(t.id)
  }
}

// ─── cancelar / rechazar (cualquiera de las dos partes) ───

async function cancelTrade(tradeRef, userId) {
  const t = findTradeByRef(tradeRef)
  if (!t) throw new Error('Trade no existe.')
  if (t.status !== 'pending') throw new Error('Trade ya no está pendiente.')
  if (String(t.offeringId) !== String(userId) && String(t.receivingId) !== String(userId)) {
    throw new Error('No participas en este trade.')
  }
  if (isExpired(t)) {
    t.status = 'expired'
    await store.saveTrades()
    throw new Error('El trade expiró.')
  }
  t.status = 'cancelled'
  await store.saveTrades()
  console.log('[TRADE]', t.shortId, 'cancelled by', userId)
  return t
}

// ─── consultas ───

function getTradesForPlayer(userId) {
  const sent = []
  const received = []
  for (const t of Object.values(store.state.trades)) {
    if (String(t.offeringId) === String(userId)) sent.push(t)
    if (String(t.receivingId) === String(userId)) received.push(t)
  }
  return { sent, received }
}

// Trade pendiente entre dos usuarios (en cualquier dirección).
function findPendingWith(userId, otherId) {
  return Object.values(store.state.trades).find(t =>
    t.status === 'pending' && (
      (String(t.offeringId) === String(userId) && String(t.receivingId) === String(otherId)) ||
      (String(t.offeringId) === String(otherId) && String(t.receivingId) === String(userId))
    )
  ) || null
}

module.exports = {
  createTrade,
  acceptTrade,
  cancelTrade,
  getTradesForPlayer,
  findPendingWith,
  findTradeByRef,
  findCharInInventory,
  removeChar,
  expireTrades,
  normalizeAll,
  TRADE_TTL_MS,
}
