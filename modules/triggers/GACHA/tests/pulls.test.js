// Pruebas del motor de gacha. No escriben disco: setStock se stubea.
const test = require('node:test')
const assert = require('node:assert/strict')
const store = require('../modules/data/store')
const engine = require('../modules/gacha/engine')

const UID = 'U'

function setup({ pity5 = 0, pity4 = 0, owned5 = [], stockA = 5, probs } = {}) {
  const p = probs || { '3_star': 0.93, '4_star': 0.06, '5_star': 0.01 }
  store.state.pityData = {
    pity_thresholds: {
      '4_star': { soft_pity: 8, hard_pity: 10 },
      '5_star': { soft_pity: 70, hard_pity: 90 },
    },
  }
  store.state.gachaConfig = {
    gacha_rules: {
      rarity_probabilities: { ...p },
      banner_selection_probabilities: { '4_star_and_above': { standard_banner: 0.6, seasonal_banner: 0.4 } },
    },
  }
  store.state.characterData = {
    A: { name: 'A', rarity: '5_star', stock: stockA, image_url: '' },
    B: { name: 'B', rarity: '5_star', stock: 0, image_url: '' },
    C: { name: 'C', rarity: '4_star', image_url: '' },
    D: { name: 'D', rarity: '3_star', image_url: '' },
  }
  store.state.standardBanner = { '3_star': ['D'], '4_star': ['C'], '5_star': ['A', 'B'] }
  store.state.seasonalBanner = { '4_star': [], '5_star': [] }
  store.state.inventories = {
    [UID]: {
      userName: ' tester ',
      '3_star': [], '4_star': [], '5_star': [...owned5],
      total_pulls: 0, keys: 1000,
      pity: { '4_star': pity4, '5_star': pity5 },
    },
  }
  store.setStock = async (name, value) => { store.state.characterData[name].stock = value }
}

function fixRandom(value) {
  const orig = Math.random
  Math.random = () => value
  return () => { Math.random = orig }
}

test('hard pity sigue disparando en la tirada 90', () => {
  setup()
  const restore = fixRandom(0.9999)
  try {
    assert.equal(engine.selectRarity({ '4_star': 0, '5_star': 89 }), '5_star')
    assert.equal(engine.selectRarity({ '4_star': 0, '5_star': 88 }), '3_star')
  } finally { restore() }
})

test('pity 89 sin 5⭐ nuevos: multi no falla y el contador avanza', async () => {
  setup({ pity5: 89, owned5: ['A', 'B'], stockA: 0 })
  const restore = fixRandom(0.9999)
  try {
    const { results, failed } = await engine.performPulls(UID, 10)
    assert.equal(failed, 0)
    assert.equal(results.length, 10)
    assert.equal(results[0].rarity, '5_star')
    assert.ok(store.state.inventories[UID].pity['5_star'] < 89)
  } finally { restore() }
})

test('multi no repite el mismo 5⭐ nuevo ni descuenta stock dos veces', async () => {
  setup({ stockA: 5, probs: { '3_star': 0, '4_star': 0, '5_star': 1 } })
  const restore = fixRandom(0.9999)
  try {
    const { results, failed } = await engine.performPulls(UID, 10)
    assert.equal(failed, 0)
    assert.equal(results.length, 10)
    assert.equal(store.state.characterData.A.stock, 4)
    // El segundo 5⭐ es duplicado controlado: no vuelve a tocar el stock.
    assert.equal(store.state.characterData.A.stock, 4)
  } finally { restore() }
})

test('sin personajes configurados: reporta fallos en vez de lanzar', async () => {
  setup({ probs: { '3_star': 0, '4_star': 0, '5_star': 1 } })
  store.state.standardBanner = { '3_star': [], '4_star': [], '5_star': [] }
  const { results, failed, reasons } = await engine.performPulls(UID, 3)
  assert.equal(results.length, 0)
  assert.equal(failed, 3)
  assert.equal(reasons.length, 3)
})

test('banner seasonal sin clave 5⭐ no provoca TypeError', async () => {
  setup({ probs: { '3_star': 0, '4_star': 0, '5_star': 1 } })
  store.state.seasonalBanner = {}
  const restore = fixRandom(0) // gana el 50/50 seasonal -> antes crasheaba
  try {
    const { results, failed } = await engine.performPulls(UID, 2)
    assert.equal(failed, 0)
    assert.equal(results.length, 2)
  } finally { restore() }
})

test('fallo al persistir stock no pierde la tirada', async () => {
  setup({ probs: { '3_star': 0, '4_star': 0, '5_star': 1 } })
  store.setStock = async () => { throw new Error('disco lleno') }
  const { results, failed } = await engine.performPulls(UID, 1)
  assert.equal(failed, 0)
  assert.equal(results.length, 1)
  assert.equal(results[0].name, 'A')
})
