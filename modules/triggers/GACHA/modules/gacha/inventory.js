// ponytail: inventory CRUD — keys, char tracking, add-to-inventory
const store = require('../data/store')

// Nunca pisamos un userName bueno con un kick_id (número) o undefined: si el nombre llega en
// "formato id", nos quedamos con el que ya teníamos para no corromper el inventario.
function isIdLike(name, userId) {
  return name == null || String(name) === String(userId) || /^\d+$/.test(String(name))
}

function ensureUser(userId, userName) {
  const u = store.getUser(userId)
  if (!isIdLike(userName, userId)) u.userName = userName
  return u
}

async function addCharacters(userId, characters, userName) {
  const u = ensureUser(userId, userName || userId)
  let added = 0
  let dropped = 0
  for (const c of characters) {
    if (!store.state.characterData[c.name]) {
      console.warn('[INV] Rejected unknown character:', c.name, '(rarity=' + c.rarity + ')')
      dropped++
      continue
    }
    const rarity = store.normalizeRarity(c.rarity)
    const arr = u[rarity]
    if (arr && !arr.includes(c.name)) {
      arr.push(c.name)
      added++
      console.log('[INV] Added', c.name, '(' + rarity + ') to', userName || userId)
    }
  }
  u.total_pulls = (u.total_pulls || 0) + added
  await store.saveInventories()
  return { added, dropped }
}

function getKeys(userId) {
  const u = store.state.inventories[userId]
  return u ? (u.keys || 0) : 0
}

async function addKeys(userId, amount, userName) {
  const u = ensureUser(userId, userName || userId)
  const before = u.keys || 0
  u.keys = before + amount
  try {
    await store.saveInventories()
  } catch (e) {
    // Rollback solo si nadie más tocó el contador mientras se escribía.
    if (u.keys === before + amount) u.keys = before
    throw e
  }
  return u.keys
}

async function spendKeys(userId, amount) {
  const u = store.state.inventories[userId]
  if (!u || (u.keys || 0) < amount) throw new Error('Not enough keys')
  const before = u.keys || 0
  u.keys = before - amount
  try {
    await store.saveInventories()
  } catch (e) {
    if (u.keys === before - amount) u.keys = before
    throw e
  }
  return u.keys
}

function getInventoryText(userId) {
  const u = store.state.inventories[userId]
  if (!u) return ['No tienes personajes aún.']

  const keys = u.keys || 0
  const totalPulls = u.total_pulls || 0
  const pity = u.pity || { '4_star': 0, '5_star': 0 }
  const hp = store.state.pityData.pity_thresholds?.['5_star']?.hard_pity || 90

  const parts = [`🔑 Keys: ${keys}  ｜  📊 Tiradas: ${totalPulls}  ｜  🎯 Pity: ${pity['5_star']}/${hp} (Faltan ${hp - pity['5_star']})`]
  for (const [r, label] of [['3_star', '3⭐'], ['4_star', '4⭐'], ['5_star', '5⭐']]) {
    const arr = u[r] || []
    if (arr.length > 0) parts.push(`${label}: ${arr.join(', ')}`)
  }

  return [parts.join('  ｜  ')]
}

module.exports = { ensureUser, addCharacters, getKeys, addKeys, spendKeys, getInventoryText }
