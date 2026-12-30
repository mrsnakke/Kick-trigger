// Smoke de integración de comandos sobre una COPIA de los datos reales.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gacha-cmds-'))
const realData = path.join(__dirname, '..', 'GachaWish')
fs.cpSync(realData, tmp, { recursive: true })
process.env.GACHA_DATA_DIR = tmp

const chat = require('../../../../modules/chat')
const replies = []
chat.sendAsBot = async (text) => { replies.push(text) }

const bus = require('../../../../lib/event-bus')
const store = require('../modules/data/store')
require('../modules/events/commands')

const msg = (content, id = '9001', name = 'Tester') => ({
  payload: { content, message_id: `m_${Date.now()}_${Math.random()}`, sender: { id, user_id: id, username: name } },
})

const tick = () => new Promise(r => setTimeout(r, 30))

test('!daily + !multi + segundo !daily: llaves y reclamo persistentes', async () => {
  await store.init()
  store.state.inventories['9001'] = {
    userName: 'Tester', '3_star': [], '4_star': [], '5_star': [],
    total_pulls: 0, keys: 0, pity: { '4_star': 0, '5_star': 0 },
  }

  bus.emit('chat.message.sent', msg('!daily'))
  await tick()
  assert.equal(store.state.inventories['9001'].keys, 10)
  assert.ok(replies.some(r => r.includes('10 🔑 llaves del daily')))

  bus.emit('chat.message.sent', msg('!multi'))
  await tick()
  const u = store.state.inventories['9001']
  assert.equal(u.keys, 0)
  assert.ok((u['3_star'] || []).length + (u['4_star'] || []).length + (u['5_star'] || []).length > 0)

  const before = replies.length
  bus.emit('chat.message.sent', msg('!daily'))
  await tick()
  assert.equal(u.keys, 0)
  assert.ok(replies.slice(before).some(r => r.includes('ya reclamaste')))
  assert.ok(u.claims && u.claims['daily:' + new Date().toISOString().slice(0, 10)])

  await store.saveInventories()
  fs.rmSync(tmp, { recursive: true, force: true })
})
