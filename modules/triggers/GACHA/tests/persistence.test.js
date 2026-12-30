// Verifica que las escrituras concurrently no dejen el JSON desfasado.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gacha-persist-'))
process.env.GACHA_DATA_DIR = tmp
const store = require('../modules/data/store')

test('saveInventories serializa escrituras y conserva el último estado', async () => {
  store.state.inventories = { U: { keys: 0, userName: 'U' } }
  const first = store.saveInventories()          // snapshot con keys=0
  store.state.inventories.U.keys = 1             // mutación concurrent (pelea/daily)
  const second = store.saveInventories()         // snapshot con keys=1
  await Promise.all([first, second])
  // La cola termina de vaciarse en el siguiente tick.
  await store.saveInventories()

  const data = JSON.parse(fs.readFileSync(path.join(tmp, 'user_inventory.json'), 'utf8'))
  assert.equal(data.U.keys, 1)
})

test('el flush final deja JSON válido', async () => {
  store.state.inventories = { U: { keys: 3, userName: 'U' } }
  await store.saveInventories()
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(tmp, 'user_inventory.json'), 'utf8')))
})

test('addKeys/spendKeys revierten si falla la escritura', async () => {
  const inventory = require('../modules/gacha/inventory')
  store.state.inventories = { U: { keys: 5, userName: 'U' } }
  const originalSave = store.saveInventories
  store.saveInventories = async () => { throw new Error('disco lleno') }
  try {
    await assert.rejects(() => inventory.addKeys('U', 3))
    assert.equal(store.state.inventories.U.keys, 5)
    await assert.rejects(() => inventory.spendKeys('U', 2))
    assert.equal(store.state.inventories.U.keys, 5)
  } finally {
    store.saveInventories = originalSave
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
