// Verifica que los mensajes largos del gacha se parten antes del límite de Kick.
const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gacha-long-'))
const realData = path.join(__dirname, '..', 'GachaWish')
fs.cpSync(realData, tmp, { recursive: true })
process.env.GACHA_DATA_DIR = tmp

const chat = require('../../../../modules/chat')
const replies = []
chat.sendAsBot = async (text) => { replies.push(text) }

const bus = require('../../../../lib/event-bus')
const store = require('../modules/data/store')
require('../modules/events/commands')

const USER_ID = '9002'
const USER_NAME = 'TesterLargo'

const msg = (content) => ({
  payload: {
    content,
    message_id: `m_${Date.now()}_${Math.random()}`,
    sender: { id: USER_ID, user_id: USER_ID, username: USER_NAME },
  },
})

const tick = () => new Promise(r => setTimeout(r, 50))

function makeUser(characterNames) {
  return {
    userName: USER_NAME,
    '3_star': [],
    '4_star': [],
    '5_star': characterNames,
    total_pulls: 0,
    keys: 0,
    pity: { '4_star': 0, '5_star': 0 },
  }
}

test('!inv parte un inventario largo en mensajes de hasta 450 caracteres', async () => {
  await store.init()

  const names = Array.from({ length: 80 }, (_, i) =>
    `Personaje de Prueba ${String(i + 1).padStart(2, '0')}`)
  store.state.inventories[USER_ID] = makeUser(names)

  const before = replies.length
  bus.emit('chat.message.sent', msg('!inv'))
  await tick()
  const sent = replies.slice(before)

  assert.ok(sent.length > 1, 'el inventario largo debe enviarse en varios mensajes')
  for (const text of sent) {
    assert.ok(text.length <= 450, `mensaje demasiado largo (${text.length}): ${text}`)
  }

  const joined = sent.join(' ')
  for (const name of names) {
    assert.ok(joined.includes(name), `falta el personaje: ${name}`)
  }
})

test('!inv envía un único mensaje cuando el inventario es corto', async () => {
  await store.init()
  const names = ['Personaje Corto A', 'Personaje Corto B']
  store.state.inventories[USER_ID] = makeUser(names)

  const before = replies.length
  bus.emit('chat.message.sent', msg('!inv'))
  await tick()
  const sent = replies.slice(before)

  assert.equal(sent.length, 1)
  assert.ok(sent[0].length <= 450)
  assert.ok(sent[0].startsWith(`@${USER_NAME}`))
  for (const name of names) assert.ok(sent[0].includes(name))
})

after(() => fs.rmSync(tmp, { recursive: true, force: true }))
