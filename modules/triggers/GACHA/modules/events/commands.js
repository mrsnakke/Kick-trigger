// ponytail: chat commands + reward redemption handling via event bus
const bus = require('../../../../../lib/event-bus')
const store = require('../data/store')
const engine = require('../gacha/engine')
const inventory = require('../gacha/inventory')
const trades = require('../trades/manager')
const seasonal = require('./seasonal')
const { sendAsBot } = require('../../../../../modules/chat')
const wsPush = require('../../lib/ws-push')
const broadcast = (...args) => wsPush.broadcast(...args)

const TAG = 'CMDS'
const DAILY_KEYS = 10
const MOD_COMMANDS = new Set(['keys', 'addchar', 'editchar', 'delchar', 'givechar', 'takechar', 'resetpity', 'setprob', 'setstock', 'banner', 'seasonal', 'reload', 'cleardata', 'gachaconfig', 'charinfo', 'announce'])

function isMod(sender) {
  return sender?.identity?.badges?.some(b => b.type === 'moderator' || b.type === 'broadcaster') || false
}

// ─── daily: reclamo persistente (antes era un Set en memoria y se podía
// reclamar dos veces reiniciando el backend) ───
function dailyClaimKey() {
  return `daily:${new Date().toISOString().slice(0, 10)}`
}

async function claimDaily(userId, userName) {
  const u = store.getUser(userId)
  u.claims = u.claims || {}
  const key = dailyClaimKey()
  if (u.claims[key]) return false

  // Marcar antes del await para que dos mensajes idénticos no den llaves dos veces.
  u.claims[key] = new Date().toISOString()
  try {
    await inventory.addKeys(userId, DAILY_KEYS, userName)
    return true
  } catch (e) {
    delete u.claims[key]
    await store.saveInventories().catch(() => {})
    throw e
  }
}

// ─── per-user pull lock (prevents race condition on rapid !pull) ───
const userLocks = new Set()

// Único punto donde se ejecutan !pull/!single/!tirada y !multi/!x10.
// Cobra las llaves, resuelve las tiradas, devuelve SOLO las que fallaron y
// guarda inventario + pity una sola vez. Ninguna excepción escapa al caller.
async function runPull(userId, userName, count) {
  const isSingle = count === 1
  if (userLocks.has(userId)) {
    reply(`@${userName} espera a que termine tu tirada anterior.`)
    return
  }
  if (inventory.getKeys(userId) < count) {
    reply(isSingle
      ? `@${userName} no tienes 🔑 llaves. Usa !daily para reclamar.`
      : `@${userName} necesitas ${count} 🔑 llaves para multi-tirada.`)
    return
  }

  userLocks.add(userId)
  try {
    await inventory.spendKeys(userId, count)
    const { results, failed } = await engine.performPulls(userId, count)
    if (failed > 0) await inventory.addKeys(userId, failed)
    await inventory.addCharacters(userId, results, userName)

    const refund = failed > 0 ? ` (${failed} fallida(s), llave(s) devuelta(s))` : ''
    if (results.length === 0) {
      reply(`@${userName} error al realizar la tirada.${refund}`)
      return
    }

    broadcast({
      event: 'gacha_wish',
      data: isSingle
        ? { pull_type: 'single', userId, userName, character: results[0] }
        : { pull_type: 'multi', userId, userName, characters: results },
    })

    if (isSingle) {
      const c = results[0]
      reply(c.rarity === '5_star'
        ? `🎉 @${userName} tiró ${c.name} (5⭐)!${refund}`
        : `@${userName} obtuviste ${c.name} (${c.rarity.replace('_star', '⭐')})${refund}`)
    } else {
      const high = results.filter(c => c.rarity === '5_star')
      reply(high.length > 0
        ? `🎉 @${userName} multi-tirada! Obtuviste ${high.length} 5⭐: ${high.map(c => c.name).join(', ')}${refund}`
        : `@${userName} multi-tirada completada. Revisa !inventario${refund}`)
    }
  } finally {
    userLocks.delete(userId)
  }
}

// ─── global redemption queue (serializes pulls) ───
const redemptionQueue = []
let processingQueue = false

async function processRedemptionQueue() {
  if (processingQueue || redemptionQueue.length === 0) return
  processingQueue = true
  while (redemptionQueue.length > 0) {
    const { payload, userId, userName, rewardTitle } = redemptionQueue.shift()
    try {
      await handleRedemption(payload, userId, userName, rewardTitle)
    } catch (e) {
      console.error('[CMDS] Redemption queue error:', e.message)
    }
  }
  processingQueue = false
}

async function handleRedemption(payload, userId, userName, rewardTitle) {
  const isMulti = rewardTitle.includes('multi') || rewardTitle.includes('x10')
  const usesKeys = rewardTitle.includes('key') || rewardTitle.includes('llave')
  const count = isMulti ? 10 : 1
  const pullType = isMulti ? 'multi' : 'single'

  if (usesKeys) await inventory.spendKeys(userId, count)
  const { results: characters, failed } = await engine.performPulls(userId, count)
  if (usesKeys && failed > 0) await inventory.addKeys(userId, failed)

  if (characters.length === 0) {
    reply(`@${userName} error al realizar la tirada.${failed ? ` (${failed} llave(s) devuelta(s))` : ''}`)
    return
  }

  await inventory.addCharacters(userId, characters, userName)

  broadcast({
    event: 'gacha_wish',
    data: {
      pull_type: pullType,
      userId,
      userName,
      characters: pullType === 'multi' ? characters : undefined,
      character: pullType === 'single' ? characters[0] : undefined,
    },
  })

  const high = characters.filter(c => c.rarity === '5_star')
  if (high.length > 0) {
    reply(`🎉 @${userName} tiró ${high.length} 5⭐: ${high.map(c => `${c.name}`).join(', ')}!`)
  }
}

// parse chat command: "!command arg1 arg2"
// args conserva el texto original (nombres de personajes/usuarios) y lowerArgs
// sirve para comparar palabras clave sin depender de mayúsculas.
function parseCmd(text) {
  const m = text.trim().match(/^!(\S+)(?:\s+(.+))?$/)
  if (!m) return null
  const args = (m[2] || '').trim()
  return { cmd: m[1].toLowerCase(), args, lowerArgs: args.toLowerCase() }
}

// Búsqueda de personajes insensible a mayúsculas. Devuelve la clave canónica
// de characterData (p. ej. "Zero Two") para no romper el resto del sistema.
function findCharacterByName(name) {
  const norm = String(name || '').trim().replace(/\s+/g, ' ').toLowerCase()
  if (!norm) return null
  const key = Object.keys(store.state.characterData).find(k => k.toLowerCase() === norm)
  return key ? { key, char: store.state.characterData[key] } : null
}

// ─── chat message chunking ───
// Kick/Twitch aceptan 500 caracteres y YouTube 200. Dejamos margen para que un
// inventario o una lista de personajes grande nunca haga fallar el envío.
const CHAT_SAFE_LIMIT = 450
const YOUTUBE_SAFE_LIMIT = 190
const SPLIT_SEPARATORS = ['  ｜  ', ' ｜ ', ' | ', ', ', ' ']

function messageLimit() {
  return bus.origin() === 'youtube' ? YOUTUBE_SAFE_LIMIT : CHAT_SAFE_LIMIT
}

function chunkMessage(text, max = messageLimit()) {
  const msg = String(text ?? '')
  if (!msg) return []
  if (msg.length <= max) return [msg]

  const chunks = []
  let rem = msg
  while (rem.length > max) {
    // Cortar preferentemente en un separador natural para no partir nombres.
    let cut = -1
    for (const sep of SPLIT_SEPARATORS) {
      const idx = rem.lastIndexOf(sep, max)
      if (idx > cut) cut = idx
    }
    if (cut <= 0) cut = max

    const chunk = rem.slice(0, cut).trimEnd()
    if (chunk) chunks.push(chunk)
    rem = rem.slice(cut).replace(/^\s+/, '')
    // Quitar el separador que quedó al inicio del siguiente trozo.
    if (rem.startsWith('｜')) rem = rem.replace(/^｜\s*/, '')
    else if (rem.startsWith('|')) rem = rem.replace(/^\|\s*/, '')
    else if (rem.startsWith(',')) rem = rem.replace(/^,\s*/, '')
  }
  if (rem) chunks.push(rem)
  return chunks
}

// send a reply to chat (parte automáticamente los mensajes largos)
async function reply(msg) {
  for (const chunk of chunkMessage(msg)) {
    try { await sendAsBot(chunk) } catch (e) { console.error('[CMDS] Failed to send chat message:', e.message) }
  }
}

// ─── eventos de temporada (Halloween, Navidad, ...) ───
// La config se edita desde el dashboard (Gacha → Eventos) y vive en
// GachaWish/seasonal_events.json. El reclamo se guarda en el inventario del usuario.
async function handleSeasonalEvent(ev, userId, userName) {
  const status = seasonal.getStatus(ev)
  const endAt = seasonal.getEndAt(ev)
  const vars = {
    user: userName,
    keys: ev.keys,
    name: ev.name,
    emoji: ev.emoji,
    end: isNaN(endAt.getTime()) ? '' : endAt.toLocaleString('es-AR'),
  }
  const message = (key) => seasonal.renderMessage(
    ev.messages?.[key] || seasonal.DEFAULT_MESSAGES[key],
    vars
  )

  if (status === 'disabled') { reply(message('disabled')); return }
  if (status === 'scheduled') { reply(message('notStarted')); return }
  if (status === 'ended') { reply(message('ended')); return }
  if (status === 'invalid') { reply(`@${userName} el evento está mal configurado. Avisá a un mod.`); return }

  const u = store.getUser(userId)
  u.eventClaims = u.eventClaims || {}
  if (u.eventClaims[ev.id]) { reply(message('already')); return }

  // Marcar antes del await para que dos mensajes duplicados no den llaves dos veces.
  u.eventClaims[ev.id] = new Date().toISOString()
  try {
    await inventory.addKeys(userId, ev.keys, userName)
    reply(message('claimed'))
  } catch (e) {
    delete u.eventClaims[ev.id]
    await store.saveInventories().catch(() => {})
    console.error('[CMDS] Event reward error:', e.message)
    reply(`@${userName} no pude entregar la recompensa. Probá de nuevo.`)
  }
}

// ─── trades: helpers de chat ───

function findUserByName(name) {
  const wanted = String(name || '').replace(/^@/, '').trim().toLowerCase()
  if (!wanted) return null
  const entry = Object.entries(store.state.inventories)
    .find(([, u]) => String(u.userName || '').toLowerCase() === wanted)
  return entry ? { id: entry[0], user: entry[1] } : null
}

async function expireTradesIfNeeded() {
  if (trades.expireTrades()) await store.saveTrades()
}

function tradeLine(t, viewerId) {
  const isRecv = String(t.receivingId) === String(viewerId)
  const other = isRecv ? t.offeringName : t.receivingName
  const detail = t.type === 'gift'
    ? (isRecv ? `te regala ${t.characterName}` : `regalas ${t.characterName}`)
    : (isRecv ? `te da ${t.characterName} por ${t.receivingCharacter}` : `das ${t.characterName} por ${t.receivingCharacter}`)
  const hours = Math.max(1, Math.ceil((new Date(t.expiresAt).getTime() - Date.now()) / 3600000))
  return `#${t.shortId} ${isRecv ? 'RECIBIDO de' : 'ENVIADO a'} @${other}: ${detail} [${hours}h]`
}

// Resuelve el trade de un comando: #id, @usuario o el único pendiente.
function resolveTradeArg(userId, arg, onlyReceived) {
  const a = String(arg || '').trim()
  if (a.startsWith('#')) return { trade: trades.findTradeByRef(a) }
  if (a.startsWith('@')) {
    const name = a.replace(/^@/, '').trim().toLowerCase()
    const other = findUserByName(name)
    if (other) return { trade: trades.findPendingWith(userId, other.id) }
    // fallback: el userName del inventario puede estar desactualizado; comparar con el nombre guardado en el trade
    const hit = Object.values(store.state.trades).find(t => t.status === 'pending' &&
      ((String(t.receivingId) === String(userId) && String(t.offeringName || '').toLowerCase() === name) ||
       (String(t.offeringId) === String(userId) && String(t.receivingName || '').toLowerCase() === name)))
    return { trade: hit || null }
  }
  if (a) return { trade: trades.findTradeByRef(a) }
  const { sent, received } = trades.getTradesForPlayer(userId)
  const pending = (onlyReceived ? received : [...received, ...sent]).filter(t => t.status === 'pending')
  if (pending.length === 0) return { error: 'no tienes trades pendientes.' }
  if (pending.length > 1) return { error: 'tienes varios trades pendientes; usa @usuario o #id.' }
  return { trade: pending[0] }
}

// `!trade` sin argumentos: instrucciones completas (intercambio + regalo).
function tradeHelp() {
  reply('📖 TRADE 5⭐ — 1) Escribe: !trade @usuario TU_CARTA por SU_CARTA ｜ 2) La otra persona escribe: !ta @tuUsuario (o solo !ta si tiene 1 pendiente) ｜ 3) Las dos cartas se intercambian al instante.')
  reply('🎁 REGALO 5⭐ — 1) Escribe: !regalar @usuario TU_CARTA ｜ 2) La otra persona escribe: !ta @tuUsuario ｜ Ver pendientes: !trades ｜ Rechazar/cancelar: !tr @usuario ｜ Ej: !trade @Fulano Zero Two por Rem')
}

function giftHelp() {
  reply('🎁 REGALO 5⭐ — 1) Escribe: !regalar @usuario TU_CARTA ｜ 2) La otra persona acepta con !ta @tuUsuario ｜ 3) La carta pasa al instante. ｜ Ver pendientes: !trades')
}

// ─── register event handlers ───

bus.on('chat.message.sent', async (data) => {
  const payload = data.payload
  const content = (payload.content || '').trim()
  const sender = payload.sender
  if (!content || !sender) return

  const userId = String(sender.id || sender.user_id || (sender.identity?.id ?? sender.username))
  const userName = sender.username || userId

  const parsed = parseCmd(content)
  if (!parsed) return

  const { cmd, args, lowerArgs } = parsed

  try {
    // Eventos de temporada: si el comando coincide con uno configurado, se
    // maneja antes del switch para no tener que tocar el core del gacha.
    const seasonalEvent = seasonal.findEvent(store.state.seasonalEvents.events, cmd)
    if (seasonalEvent) {
      await handleSeasonalEvent(seasonalEvent, userId, userName)
      return
    }

    switch (cmd) {
      case 'daily': {
        try {
          if (!(await claimDaily(userId, userName))) {
            reply(`@${userName} ya reclamaste tus llaves hoy!`)
          } else {
            reply(`@${userName} recibiste ${DAILY_KEYS} 🔑 llaves del daily!`)
          }
        } catch (e) {
          console.error('[CMDS] Daily error:', e.message)
          reply(`@${userName} no pude entregarte las llaves. Probá de nuevo.`)
        }
        break
      }

      case 'inventario':
      case 'inventory':
      case 'inv': {
        const texts = inventory.getInventoryText(userId)
        for (const text of texts) {
          await reply(`@${userName} ${text}`)
        }
        const { sent, received } = trades.getTradesForPlayer(userId)
        const pending = [...sent, ...received].filter(t => t.status === 'pending').length
        if (pending > 0) await reply(`@${userName} 📬 Tienes ${pending} trade(s) pendiente(s). Usa !trades`)
        break
      }

      case 'top': {
        function charCount(u) {
          const s = new Set()
          for (const r of ['5_star', '4_star', '3_star'])
            for (const n of (u[r] || [])) s.add(n)
          return s.size
        }
        const sorted = Object.entries(store.state.inventories)
          .sort((a, b) => (charCount(b[1]) - charCount(a[1])))
          .slice(0, 3)
        if (sorted.length === 0) { reply(`@${userName} no hay coleccionistas aún.`); break }

        const medals = ['🥇', '🥈', '🥉']
        const lines = sorted.map(([id, u], i) => `${medals[i]} ${u.userName || id}: ${charCount(u)} personajes`)

        const allByChars = Object.entries(store.state.inventories)
          .sort((a, b) => (charCount(b[1]) - charCount(a[1])))
        const myRank = allByChars.findIndex(([id]) => id === userId)
        const rankStr = myRank !== -1 ? ` ｜ Tu puesto: #${myRank + 1}` : ''

        reply(`@${userName} 🏆 Top Coleccionistas ｜ ${lines.join('  •  ')}${rankStr}`)
        break
      }

      case 'pull':
      case 'single':
      case 'tirada': {
        await runPull(userId, userName, 1)
        break
      }

      case 'multi':
      case 'x10': {
        await runPull(userId, userName, 10)
        break
      }

      case 'trade': {
        await expireTradesIfNeeded()
        if (!args || /^(help|ayuda|\?)$/i.test(args)) { tradeHelp(); break }

        let offeringChar, receivingChar, receivingName
        const newFmt = args.match(/^@(\S+)\s+(.+?)\s+por\s+(.+)$/i)
        if (newFmt) {
          receivingName = newFmt[1].trim()
          offeringChar = newFmt[2].trim()
          receivingChar = newFmt[3].trim()
        } else {
          // compatibilidad con el formato viejo: !trade <mi> por <su> @usuario
          const oldFmt = args.match(/^(.+?)\s+por\s+(.+?)\s+@(\S+)$/i)
          if (!oldFmt) {
            reply(`@${userName} formato: !trade @usuario TU_CARTA por SU_CARTA (escribe !trade para ver la ayuda)`)
            break
          }
          offeringChar = oldFmt[1].trim()
          receivingChar = oldFmt[2].trim()
          receivingName = oldFmt[3].trim()
        }

        const recv = findUserByName(receivingName)
        if (!recv) {
          reply(`@${userName} usuario @${receivingName.replace(/^@/, '')} no encontrado. Debe haber usado el gacha al menos una vez.`)
          break
        }
        if (String(recv.id) === String(userId)) { reply(`@${userName} no puedes tradear contigo mismo.`); break }

        try {
          const t = await trades.createTrade(userId, userName, recv.id, recv.user.userName || receivingName, offeringChar, receivingChar)
          reply(`📨 @${userName} propone a @${t.receivingName}: ${t.characterName} ↔ ${t.receivingCharacter} (5⭐). @${t.receivingName}, escribe !ta @${userName} para aceptar o !tr @${userName} para rechazar.`)
          broadcast({ event: 'trade_created', data: t })
        } catch (e) { reply(`@${userName} ${e.message}`) }
        break
      }

      case 'regalar':
      case 'gift':
      case 'dar': {
        await expireTradesIfNeeded()
        if (!args || /^(help|ayuda|\?)$/i.test(args)) { giftHelp(); break }

        const giftMatch = args.match(/^@(\S+)\s+(.+)$/)
        if (!giftMatch) {
          reply(`@${userName} formato: !regalar @usuario TU_CARTA (escribe !trade para ver la ayuda)`)
          break
        }
        const recv = findUserByName(giftMatch[1])
        if (!recv) { reply(`@${userName} usuario @${giftMatch[1].replace(/^@/, '')} no encontrado.`); break }
        if (String(recv.id) === String(userId)) { reply(`@${userName} no puedes regalarte una carta a ti mismo.`); break }

        try {
          const t = await trades.createTrade(userId, userName, recv.id, recv.user.userName || giftMatch[1], giftMatch[2].trim(), null)
          reply(`🎁 @${userName} regala ${t.characterName} (5⭐) a @${t.receivingName}. @${t.receivingName}, escribe !ta @${userName} para aceptar o !tr @${userName} para rechazar.`)
          broadcast({ event: 'trade_created', data: t })
        } catch (e) { reply(`@${userName} ${e.message}`) }
        break
      }

      case 'trades': {
        await expireTradesIfNeeded()
        const { sent, received } = trades.getTradesForPlayer(userId)
        const pending = [...received, ...sent].filter(t => t.status === 'pending')
        if (pending.length === 0) {
          reply(`@${userName} no tienes trades pendientes. Usa !trade para ver cómo tradear.`)
          break
        }
        await reply(`@${userName} 📬 Trades pendientes: ${pending.map(t => tradeLine(t, userId)).join(' ｜ ')}`)
        break
      }

      case 'ta':
      case 'taceptar':
      case 'aceptar_trade':
      case 'accept_trade': {
        await expireTradesIfNeeded()
        const { trade, error } = resolveTradeArg(userId, args, true)
        if (error) { reply(`@${userName} ${error}`); break }
        if (!trade) { reply(`@${userName} no encontré ese trade. Usa !trades para ver los pendientes.`); break }
        if (String(trade.receivingId) !== String(userId)) {
          reply(`@${userName} ese trade no es para ti (lo enviaste tú o es de otra persona).`)
          break
        }
        try {
          const t = await trades.acceptTrade(trade.id, userId)
          const done = t.type === 'gift'
            ? `🎁 @${t.offeringName} regaló ${t.characterName} a @${t.receivingName}.`
            : `✅ @${t.offeringName} y @${t.receivingName} intercambiaron ${t.characterName} ↔ ${t.receivingCharacter}.`
          reply(done)
          broadcast({ event: 'trade_updated', data: t })
        } catch (e) { reply(`@${userName} ${e.message}`) }
        break
      }

      case 'tr':
      case 'trechazar':
      case 'rechazar_trade':
      case 'reject_trade': {
        await expireTradesIfNeeded()
        const { trade, error } = resolveTradeArg(userId, args, false)
        if (error) { reply(`@${userName} ${error}`); break }
        if (!trade) { reply(`@${userName} no encontré ese trade. Usa !trades para ver los pendientes.`); break }
        try {
          const t = await trades.cancelTrade(trade.id, userId)
          const isReceiver = String(t.receivingId) === String(userId)
          const other = isReceiver ? t.offeringName : t.receivingName
          reply(`@${userName} ${isReceiver ? 'rechazó' : 'canceló'} el trade #${t.shortId} con @${other}.`)
          broadcast({ event: 'trade_updated', data: t })
        } catch (e) { reply(`@${userName} ${e.message}`) }
        break
      }

      case 'gachahelp': {
        const eventHelp = (store.state.seasonalEvents.events || [])
          .filter(ev => seasonal.getStatus(ev) !== 'disabled')
          .map(ev => `!${ev.command} (${ev.name})`)
        reply(`@${userName} 🎴 GACHA: !daily ｜ !pull / !multi ｜ !inventario ｜ !lista ｜ !top ｜ !pj <carta> ｜ !Sinv ｜ !trades${eventHelp.length ? ' ｜ Eventos: ' + eventHelp.join(' ｜ ') : ''}`)
        tradeHelp()
        break
      }

      case 'keys': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        const [target, amountStr] = args.split(/\s+/)
        const amount = parseInt(amountStr, 10)
        if (!target || isNaN(amount) || amount <= 0) { reply(`@${userName} uso: !keys @usuario <cantidad>`); break }
        const targetEntry = Object.entries(store.state.inventories).find(([id, u]) => u.userName?.toLowerCase() === target.replace('@', '').toLowerCase())
        if (!targetEntry) { reply(`@${userName} usuario @${target} no encontrado.`); break }
        const [targetId] = targetEntry
        await inventory.addKeys(targetId, amount, targetEntry[1].userName)
        reply(`@${userName} añadidas ${amount} llaves a @${targetEntry[1].userName || targetId}. Total: ${store.state.inventories[targetId].keys}`)
        break
      }

      case 'givechar': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        const [target, ...charParts] = args.split(/\s+/)
        const charName = charParts.join(' ')
        if (!target || !charName) { reply(`@${userName} uso: !givechar @usuario <personaje>`); break }
        const targetEntry = Object.entries(store.state.inventories).find(([id, u]) => u.userName?.toLowerCase() === target.replace('@', '').toLowerCase())
        if (!targetEntry) { reply(`@${userName} usuario @${target} no encontrado.`); break }
        const [targetId] = targetEntry
        const found = findCharacterByName(charName)
        if (!found) { reply(`@${userName} personaje "${charName}" no existe.`); break }
        const char = found.char
        await inventory.addCharacters(targetId, [{ ...char, rarity: char.rarity }], targetEntry[1].userName)
        reply(`@${userName} ${char.name || found.key} (${char.rarity}) dado a @${targetEntry[1].userName || targetId}`)
        break
      }

      case 'takechar': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        const [target, ...charParts2] = args.split(/\s+/)
        const charName2 = charParts2.join(' ')
        if (!target || !charName2) { reply(`@${userName} uso: !takechar @usuario <personaje>`); break }
        const targetEntry2 = Object.entries(store.state.inventories).find(([id, u]) => u.userName?.toLowerCase() === target.replace('@', '').toLowerCase())
        if (!targetEntry2) { reply(`@${userName} usuario @${target} no encontrado.`); break }
        const [targetId2] = targetEntry2
        const removed = trades.removeChar ? trades.removeChar(targetId2, charName2) : false
        if (!removed) { reply(`@${userName} @${target} no tiene ${charName2}.`); break }
        await store.saveInventories()
        reply(`@${userName} ${charName2} quitado a @${targetEntry2[1].userName || targetId2}`)
        break
      }

      case 'resetpity': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        const [target, pityType] = args.split(/\s+/)
        const targetEntry3 = target ? Object.entries(store.state.inventories).find(([id, u]) => u.userName?.toLowerCase() === target.replace('@', '').toLowerCase()) : null
        if (target) {
          if (!targetEntry3) { reply(`@${userName} usuario @${target} no encontrado.`); break }
          const [targetId3] = targetEntry3
          const p = store.getPity(targetId3)
          if (pityType === '4') p['4_star'] = 0
          else if (pityType === '5') p['5_star'] = 0
          else { p['4_star'] = 0; p['5_star'] = 0 }
          await store.saveInventories()
          reply(`@${userName} pity reseteado para @${targetEntry3[1].userName || targetId3}`)
        } else {
          const p = store.getPity(userId)
          if (pityType === '4') p['4_star'] = 0
          else if (pityType === '5') p['5_star'] = 0
          else { p['4_star'] = 0; p['5_star'] = 0 }
          await store.saveInventories()
          reply(`@${userName} tu pity reseteado.`)
        }
        break
      }

      case 'setprob': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        const [rarity, valStr] = lowerArgs.split(/\s+/)
        const val = parseFloat(valStr)
        if (!rarity || isNaN(val)) { reply(`@${userName} uso: !setprob <rareza> <valor>`); break }
        const cfg = store.state.gachaConfig
        if (!cfg.gacha_rules) cfg.gacha_rules = {}
        if (!cfg.gacha_rules.rarity_probabilities) cfg.gacha_rules.rarity_probabilities = {}
        const probs = cfg.gacha_rules.rarity_probabilities
        const old = probs[rarity]
        probs[rarity] = val
        const sum = Object.values(probs).reduce((a, b) => (Number(b) || 0) + a, 0)
        if (Math.abs(sum - 1) > 0.0001) {
          if (old === undefined) delete probs[rarity]
          else probs[rarity] = old
          reply(`@${userName} las probabilidades deben sumar 1 (ahora dan ${sum.toFixed(3)}).`)
          break
        }
        await store.saveGachaConfig()
        reply(`@${userName} prob ${rarity} = ${val}`)
        break
      }

      case 'setstock': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        const stockMatch = args.match(/^(.+?)\s+(-?\d+)$/)
        if (!stockMatch) { reply(`@${userName} uso: !setstock <personaje> <stock>`); break }
        const foundStock = findCharacterByName(stockMatch[1])
        const stock = parseInt(stockMatch[2], 10)
        if (!foundStock) { reply(`@${userName} personaje no existe.`); break }
        await store.setStock(foundStock.key, stock)
        reply(`@${userName} stock ${foundStock.key} = ${stock}`)
        break
      }

      case 'banner': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        const [bannerType] = lowerArgs.split(/\s+/)
        if (!['standard', 'seasonal'].includes(bannerType)) { reply(`@${userName} uso: !banner <standard|seasonal>`); break }
        const b = store.state[bannerType === 'standard' ? 'standardBanner' : 'seasonalBanner']
        const lines = Object.entries(b).map(([r, arr]) => `${r}: ${arr.length} (${arr.join(', ')})`)
        reply(`@${userName} ${bannerType} banner: ${lines.join(' | ')}`)
        break
      }

      case 'seasonal': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        const [action] = lowerArgs.split(/\s+/)
        const restArgs = args.replace(/^\S+\s*/, '').trim()
        if (action === 'add') {
          const addMatch = restArgs.match(/^(.+?)\s+(\d+)$/)
          if (!addMatch) { reply(`@${userName} uso: !seasonal add <personaje> <stock>`); break }
          const stock4 = parseInt(addMatch[2], 10)
          const found4 = findCharacterByName(addMatch[1])
          if (!found4) { reply(`@${userName} personaje no existe.`); break }
          const charName4 = found4.key
          const all = store.getAllSeasonalCharacters()
          if (all.find(c => c.name === charName4)) { reply(`@${userName} ya está en seasonal.`); break }
          const charData = found4.char
          const rarity = typeof charData.rarity === 'number' ? `${charData.rarity}_star` : (charData.rarity || '5_star')
          const season = store.getOrCreateSeason()
          season.characters.push({ name: charName4, rarity, stock: stock4 })
          if (!store.state.seasonalBanner[rarity]) store.state.seasonalBanner[rarity] = []
          if (!store.state.seasonalBanner[rarity].includes(charName4)) store.state.seasonalBanner[rarity].push(charName4)
          await store.saveBanner('seasonal')
          reply(`@${userName} ${charName4} añadido a ${season.label} (stock ${stock4})`)
        } else if (action === 'remove' && restArgs) {
          const found5 = findCharacterByName(restArgs)
          if (!found5) { reply(`@${userName} personaje no existe.`); break }
          const charName5 = found5.key
          for (const s of store.state.seasonData.seasons) s.characters = s.characters.filter(c => c.name !== charName5)
          // Quitar de TODAS las rarezas (un 4⭐ no debe borrarse del array de 5⭐).
          for (const r of Object.keys(store.state.seasonalBanner)) {
            store.state.seasonalBanner[r] = (store.state.seasonalBanner[r] || []).filter(c => c !== charName5)
          }
          await store.saveBanner('seasonal')
          reply(`@${userName} ${charName5} quitado de seasonal`)
        } else {
          reply(`@${userName} uso: !seasonal add <personaje> <stock> | !seasonal remove <personaje>`)
        }
        break
      }

      case 'reload': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        if (userLocks.size > 0) { reply(`@${userName} no se puede recargar: hay tiradas en curso.`); break }
        await store.init()
        trades.normalizeAll()
        trades.expireTrades()
        await store.saveTrades()
        reply(`@${userName} datos recargados desde disco.`)
        break
      }

      case 'cleardata': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        if (lowerArgs !== 'confirm') { reply(`@${userName} uso: !cleardata confirm (ELIMINA TODO)`); break }
        store.state.inventories = {}
        store.state.trades = {}
        store.state.tradeHistory = []
        await store.saveInventories()
        await store.saveTrades()
        await store.saveTradeHistory()
        reply(`@${userName} TODOS LOS DATOS BORRADOS.`)
        break
      }

      case 'gachaconfig': {
        const cfg = store.state.gachaConfig.gacha_rules || {}
        const probs = cfg.rarity_probabilities || {}
        const lines = Object.entries(probs).map(([k, v]) => `${k}: ${(v * 100).toFixed(2)}%`)
        reply(`@${userName} Gacha Config: ${lines.join(' | ')}`)
        break
      }

      case 'charinfo': {
        const name = args.trim()
        if (!name) { reply(`@${userName} uso: !charinfo <personaje>`); break }
        const found = findCharacterByName(name)
        if (!found) { reply(`@${userName} personaje no encontrado.`); break }
        const c = found.char
        const banner = store.findBannerForChar(found.key) || 'unknown'
        reply(`@${userName} ${c.name} | ${c.rarity} | ${banner} | stock: ${c.stock ?? '∞'}`)
        break
      }

      case 'announce': {
        if (!isMod(sender)) { reply(`@${userName} solo moderadores.`); break }
        if (!args.trim()) { reply(`@${userName} uso: !announce <mensaje>`); break }
        reply(args.trim())
        break
      }

      case 'pj': {
        const charName = args.trim()
        if (!charName) { reply(`@${userName} uso: !pj <personaje>`); break }
        const norm = charName.toLowerCase()
        const cKey = Object.keys(store.state.characterData).find(k => k.toLowerCase() === norm)
        if (!cKey) { reply(`@${userName} personaje "${charName}" no encontrado.`); break }
        const c = store.state.characterData[cKey]
        const inv = store.state.inventories
        let totalInInventories = 0
        let userOwnsCharacter = false
        const owners = []
        for (const [uid, uinv] of Object.entries(inv)) {
          let count = 0
          for (const r of ['5_star', '4_star', '3_star']) {
            if (uinv[r]) count += uinv[r].filter(n => n.toLowerCase() === norm).length
          }
          if (count > 0) {
            totalInInventories += count
            const ownerName = (uinv.userName && uinv.userName !== '%user%') ? uinv.userName : uid
            owners.push({ userName: ownerName, count })
            if (uid === userId) userOwnsCharacter = true
          }
        }
        broadcast({
          type: 'showCharacter',
          data: {
            character: {
              name: c.name || cKey,
              image: store.normalizeImageUrl(c.image_url),
              imagePosition: c.image_position || null,
              quality: typeof c.rarity === 'string' ? parseInt(c.rarity.match(/^(\d+)/)?.[1] || '0') : (c.rarity || 0),
            },
            userOwnsCharacter,
            totalInInventories,
            owners,
          },
        })
        reply(`@${userName} mostrando carta de ${c.name || cKey} en overlay.`)
        break
      }

      case 'sinv': {
        const u = store.state.inventories[userId]
        if (!u) { reply(`@${userName} no tienes inventario aún.`); break }
        const pity = u.pity || { '4_star': 0, '5_star': 0 }
        const hp = store.state.pityData.pity_thresholds?.['5_star']?.hard_pity || 90
        const pullsLeft = hp - pity['5_star']

        // Índice de personajes por nombre en minúsculas (el banner y el inventario
        // pueden diferir en mayúsculas, p. ej. "albedo" vs "Albedo").
        const charByLower = new Map()
        for (const [k, c] of Object.entries(store.state.characterData)) {
          charByLower.set(k.toLowerCase(), c)
        }
        const infoOf = (name) => {
          const c = charByLower.get(String(name).toLowerCase()) || store.state.characterData[name] || {}
          let rarity = c.rarity
          if (typeof rarity === 'number') rarity = `${rarity}_star`
          else if (typeof rarity === 'string' && !rarity.includes('_star')) rarity = `${rarity}_star`
          return {
            name: c.name || name,
            rarity: rarity || '5_star',
            image: store.normalizeImageUrl(c.image_url),
          }
        }

        // Personajes poseídos (nombres en minúsculas para comparar sin ambigüedad).
        const ownedLower = new Set()
        for (const r of ['5_star', '4_star', '3_star']) {
          for (const n of (u[r] || [])) ownedLower.add(String(n).toLowerCase())
        }

        // Destacados: sus 5★ y luego 4★ (las 3★ se resumen en un contador).
        const highlights = []
        for (const r of ['5_star', '4_star']) {
          const seen = new Set()
          const list = (u[r] || [])
            .filter((n) => {
              const k = String(n).toLowerCase()
              if (seen.has(k)) return false
              seen.add(k)
              return true
            })
            .sort((a, b) => a.localeCompare(b))
          for (const n of list) highlights.push(infoOf(n))
        }

        // "Obtenible actualmente": banner estándar + temporada con stock disponible.
        const obtainable = new Map()
        const addObtainable = (name, rarity) => {
          const k = String(name).toLowerCase()
          if (!k || obtainable.has(k)) return
          const info = infoOf(name)
          obtainable.set(k, { name: info.name, rarity: rarity || info.rarity, image: info.image })
        }
        const std = store.state.standardBanner || {}
        for (const r of ['3_star', '4_star', '5_star']) {
          for (const n of (std[r] || [])) addObtainable(n, r)
        }
        for (const c of store.getAllSeasonalCharacters()) {
          const stock = store.getStock(c.name)
          if (stock === undefined || stock > 0) addObtainable(c.name)
        }

        const missing = []
        for (const [k, info] of obtainable) {
          if (!ownedLower.has(k)) missing.push(info)
        }
        missing.sort((a, b) => a.name.localeCompare(b.name))

        broadcast({
          type: 'showInventory',
          data: {
            userName,
            keys: u.keys || 0,
            totalPulls: u.total_pulls || 0,
            pity4: pity['4_star'],
            pity5: pity['5_star'],
            hardPity: hp,
            pullsLeft,
            highlights,
            ownedCounts: {
              '3_star': (u['3_star'] || []).length,
              '4_star': (u['4_star'] || []).length,
              '5_star': (u['5_star'] || []).length,
            },
            obtainable: {
              total: obtainable.size,
              owned: obtainable.size - missing.length,
              missing,
            },
          },
        })
        reply(`@${userName} mostrando inventario en overlay.`)
        break
      }

      case 'lista': {
        const std = store.state.standardBanner
        const std4 = (std['4_star'] || []).join(', ')
        const std5 = (std['5_star'] || []).join(', ')
        await reply(`@${userName} 📋 4⭐: ${std4} | 5⭐: ${std5}`)

        function hasStock(name) {
          const s = store.getStock(name)
          if (s !== undefined) return s > 0
          const all = store.getAllSeasonalCharacters()
          const entry = all.find(c => c.name === name)
          return entry ? entry.stock > 0 : true
        }

        const sea = store.state.seasonalBanner
        const sea4 = (sea['4_star'] || []).filter(hasStock)
        const sea5 = (sea['5_star'] || []).filter(hasStock)
        if (sea4.length + sea5.length === 0) {
          await reply(`@${userName} No hay personajes promocionales disponibles de momento.`)
        } else {
          const parts = []
          if (sea4.length) parts.push(`4⭐: ${sea4.join(', ')}`)
          if (sea5.length) parts.push(`5⭐: ${sea5.join(', ')}`)

          await reply(`@${userName} 🎉 Promocional: ${parts.join(' | ')}`)
        }
        break
      }

      default:
        // not a gacha command, ignore
        break
    }
  } catch (e) {
    console.error('[CMDS] Error handling cmd', cmd + ':', e.message)
  }
})
// ponytail: channel-point redemptions disabled — pulls only via chat commands (!pull/!multi/!tirada/!x10)
// bus.on('channel.reward.redemption.updated', (data) => {
//   const payload = data.payload
//   const reward = payload.reward
//   const redeemer = payload.redeemer
//   if (!reward || !redeemer) return
//
//   const userId = String(redeemer.id || redeemer.user_id || redeemer.username)
//   const userName = redeemer.username || userId
//   const rewardTitle = (reward.title || '').toLowerCase()
//
//   logger.log(TAG, `Redemption queued: ${userName} -> ${rewardTitle}`)
//
//   redemptionQueue.push({ payload, userId, userName, rewardTitle })
//   processRedemptionQueue()
// })

// ─── skeleton handlers for remaining known events ───
bus.on('channel.followed', (data) => {
  console.log('[CMDS] Follow:', data.payload?.followed?.username || 'unknown')
})
bus.on('channel.subscription.new', (data) => {
  console.log('[CMDS] New sub:', data.payload?.subscriber?.username || 'unknown', '(' + (data.payload?.subscriber_tier || '?') + ')')
})
bus.on('channel.subscription.renewal', (data) => {
  console.log('[CMDS] Sub renewal:', data.payload?.subscriber?.username || 'unknown')
})
bus.on('channel.subscription.gifts', (data) => {
  console.log('[CMDS] Sub gifts:', data.payload?.gifter?.username || 'unknown', 'x' + (data.payload?.amount || '?'))
})
bus.on('livestream.status.updated', (data) => {
  console.log('[CMDS] Livestream:', data.payload?.livestream?.is_live ? 'ONLINE' : 'OFFLINE')
})
bus.on('moderation.banned', (data) => {
  console.log('[CMDS] Ban:', data.payload?.user?.username || 'unknown')
})
bus.on('kicks.gifted', (data) => {
  console.log('[CMDS] Kicks gifted by', data.payload?.gifter?.username || 'unknown')
})

console.log('[CMDS] All event handlers registered')
