// ponytail: gacha pull & pity logic, pure functions operating on store state
const store = require('../data/store')

function selectRarity(pity) {
  const pityData = store.state.pityData.pity_thresholds
  // pity counts pulls since last hit; the current pull is pity+1, so the
  // guarantee must trigger when pity reaches hard_pity - 1
  if (pity['5_star'] >= pityData['5_star'].hard_pity - 1) return '5_star'
  if (pity['4_star'] >= pityData['4_star'].hard_pity - 1) return '4_star'

  const probs = { ...store.state.gachaConfig.gacha_rules.rarity_probabilities }
  if (pity['5_star'] >= pityData['5_star'].soft_pity - 1) probs['5_star'] += 0.1
  if (pity['4_star'] >= pityData['4_star'].soft_pity - 1) probs['4_star'] += 0.1

  const r = Math.random()
  let cum = 0
  if (r < (cum += probs['5_star'])) return '5_star'
  if (r < (cum += probs['4_star'])) return '4_star'
  return '3_star'
}

function updatePity(pity, rarity) {
  if (rarity === '5_star') { pity['5_star'] = 0; pity['4_star']++ }
  else if (rarity === '4_star') { pity['4_star'] = 0; pity['5_star']++ }
  else { pity['4_star']++; pity['5_star']++ }
}

function pickRandom(arr) { return arr[Math.floor(Math.random() * arr.length)] }

function poolOf(banner, rarity) {
  return Array.isArray(banner && banner[rarity]) ? banner[rarity] : []
}

function getAvailable(names) {
  if (!Array.isArray(names)) return []
  return names.filter(n => {
    const c = store.state.characterData[n]
    return c && (c.stock === undefined || c.stock > 0)
  })
}

// `extraOwned` evita repetir cartas dentro de UNA MISMA multi-tirada: el
// inventario todavía no se actualizó cuando se resuelve la tirada #2.
function isOwned(userId, rarity, name, extraOwned) {
  if (extraOwned && extraOwned.has(name)) return true
  const arr = store.state.inventories[userId] && store.state.inventories[userId][rarity]
  return Array.isArray(arr) && arr.includes(name)
}

function getNewChars(names, userId, rarity, extraOwned) {
  if (!Array.isArray(names)) return []
  return names.filter(n => !isOwned(userId, rarity, n, extraOwned))
}

function validChars(names) {
  if (!Array.isArray(names)) return []
  return names.filter(n => !!store.state.characterData[n])
}

function selectCharacter(rarity, userId, extraOwned = null) {
  const sd = store.state
  let pool
  let bannerSource = 'standard'

  if (rarity === '3_star') {
    pool = poolOf(sd.standardBanner, '3_star')
  } else if (rarity === '4_star') {
    const bp = sd.gachaConfig.gacha_rules?.banner_selection_probabilities?.['4_star_and_above']
    const seasonalProb = bp?.seasonal_banner ?? 0.4
    const isSeasonal = Math.random() < seasonalProb
    pool = isSeasonal ? poolOf(sd.seasonalBanner, '4_star') : poolOf(sd.standardBanner, '4_star')
    bannerSource = isSeasonal ? 'seasonal' : 'standard'
  } else if (rarity === '5_star') {
    const bp = sd.gachaConfig.gacha_rules?.banner_selection_probabilities?.['4_star_and_above']
    const seasonalProb = bp?.seasonal_banner ?? 0.5
    const won5050 = Math.random() < seasonalProb
    const seasonal = poolOf(sd.seasonalBanner, '5_star')
    const standard = poolOf(sd.standardBanner, '5_star')
    const preferred = won5050 ? seasonal : standard
    const fallback = won5050 ? standard : seasonal
    bannerSource = won5050 ? 'seasonal' : 'standard'

    const availPreferred = getAvailable(preferred)
    const availFallback = getAvailable(fallback)

    // 1) personaje 5⭐ nuevo en el banner ganado; 2) nuevo en el otro banner.
    const newPreferred = getNewChars(availPreferred, userId, rarity, extraOwned)
    if (newPreferred.length > 0) return sd.characterData[pickRandom(newPreferred)]
    const newFallback = getNewChars(availFallback, userId, rarity, extraOwned)
    if (newFallback.length > 0) return sd.characterData[pickRandom(newFallback)]

    // 3) no quedan 5⭐ nuevos: duplicado controlado. NO consume stock, así el
    // pity garantizado nunca se atasca en 89/90. Se prefiere el banner ganado.
    const allPreferred = validChars(preferred)
    const allFallback = validChars(fallback)
    const dupPool = availPreferred.length > 0 ? availPreferred
      : availFallback.length > 0 ? availFallback
      : allPreferred.length > 0 ? allPreferred
      : allFallback
    if (dupPool.length > 0) return sd.characterData[pickRandom(dupPool)]
    return null // no hay ningún 5⭐ configurado: la tirada se reporta como fallida
  }

  if (!pool || pool.length === 0) {
    pool = poolOf(sd.standardBanner, rarity)
    bannerSource = 'standard'
    if (!pool || pool.length === 0) return null
  }

  let avail = getAvailable(pool)
  if (avail.length === 0 && bannerSource === 'seasonal') {
    avail = getAvailable(poolOf(sd.standardBanner, rarity))
  }
  if (avail.length === 0) avail = validChars(pool) // stock agotado: se puede duplicar
  if (avail.length === 0) return null

  return sd.characterData[pickRandom(avail)] || null
}

// Resuelve `count` tiradas de forma atómica desde el punto de vista del
// llamador: nunca lanza, devuelve cuántas fallaron para reembolsar exactamente
// esa cantidad de llaves, y agrupa la persistencia en un solo punto.
async function performPulls(userId, count = 1) {
  const results = []
  const reasons = []
  let failed = 0
  const ownedThisBatch = {
    '3_star': new Set(), '4_star': new Set(), '5_star': new Set(),
  }
  const total = Math.max(0, Number(count) || 0)

  for (let i = 0; i < total; i++) {
    try {
      const pity = store.getPity(userId)
      const rarity = selectRarity(pity)
      const char = selectCharacter(rarity, userId, ownedThisBatch[rarity])

      if (!char) {
        failed++
        reasons.push(`sin personajes ${rarity} disponibles`)
        continue
      }

      const ownedInInventory = (store.state.inventories[userId]?.[rarity] || []).includes(char.name)
      const pickedThisBatch = ownedThisBatch[rarity].has(char.name)
      const isNew = !ownedInInventory && !pickedThisBatch

      if (isNew) {
        ownedThisBatch[rarity].add(char.name)
        if (char.stock !== undefined && char.stock > 0) {
          const newStock = Math.max(0, char.stock - 1)
          char.stock = newStock // el engine usa la misma referencia de characterData
          try {
            await store.setStock(char.name, newStock)
          } catch (e) {
            // Un fallo de disco no debe costarle la tirada ni las llaves al usuario.
            console.warn('[ENGINE] No se pudo persistir stock de', char.name + ':', e.message)
          }
        }
      }

      updatePity(pity, rarity)
      results.push({ ...char, rarity, image_url: store.normalizeImageUrl(char.image_url) })
    } catch (e) {
      failed++
      reasons.push(e.message)
      console.error('[ENGINE] Pull fallido:', e.message)
    }
  }

  return { results, failed, reasons }
}

// Wrappers compatibles con los callers anteriores.
async function performPull(userId) {
  return (await performPulls(userId, 1)).results[0] || null
}

async function performMultiPull(userId) {
  return (await performPulls(userId, 10)).results
}

module.exports = { performPull, performMultiPull, performPulls, selectRarity }
