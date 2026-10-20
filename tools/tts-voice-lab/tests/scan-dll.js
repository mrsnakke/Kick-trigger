// Escanea el DLL del adapter buscando cadenas de interes (URLs, version, UA)
const fs = require('fs')

const dll = process.argv[2] || 'E:\\Sapi5_v029\\x64\\NaturalVoiceSAPIAdapter.dll'
const buf = fs.readFileSync(dll)
console.log('DLL:', dll, 'bytes:', buf.length)

function extractAscii(off) {
  let end = off
  while (end < buf.length && buf[end] !== 0) end++
  return buf.toString('latin1', off, end)
}
function extractUtf16(off) {
  let end = off
  while (end + 1 < buf.length && !(buf[end] === 0 && buf[end + 1] === 0)) end += 2
  return buf.toString('utf16le', off, end)
}
function findAscii(s) {
  const needle = Buffer.from(s, 'latin1')
  const res = []
  let i = buf.indexOf(needle)
  while (i !== -1) { res.push(i); i = buf.indexOf(needle, i + 1) }
  return res
}
function findUtf16(s) {
  const needle = Buffer.from(s, 'utf16le')
  const res = []
  let i = buf.indexOf(needle)
  while (i !== -1) { res.push(i); i = buf.indexOf(needle, i + 1) }
  return res
}

const patterns = [
  'speech.platform.bing.com',
  'api.msedgeservices.com',
  'readaloud/edge/v1',
  'TrustedClientToken',
  'Ocp-Apim-Subscription-Key',
  'Sec-MS-GEC-Version',
  'readaloud/voices/list',
  'Sec-MS-GEC',
]
for (const p of patterns) {
  const a = findAscii(p)
  const u = findUtf16(p)
  console.log('\n=== "' + p + '" ===')
  console.log('  ASCII offsets :', a)
  if (a.length && a.length < 6) a.forEach(o => console.log('    -> ' + extractAscii(o)))
  console.log('  UTF16 offsets :', u)
  if (u.length && u.length < 6) u.forEach(o => console.log('    -> ' + extractUtf16(o)))
}

// Buscar versiones tipo 1-1xx
const verRe = /1-\d{2,3}\.\d+\.\d+\.\d+/g
const collected = new Set()
for (const m of buf.toString('latin1').matchAll(verRe)) collected.add(m[0] + '  @ascii ' + m.index)
for (const m of buf.toString('utf16le').matchAll(verRe)) collected.add(m[0])
console.log('\n=== version strings 1-x.y.z ===')
for (const v of collected) console.log('  ' + v)

// User-Agent
const uaAscii = findAscii('Mozilla/5.0')
const uaUtf = findUtf16('Mozilla/5.0')
console.log('\n=== Mozilla/5.0 ===')
console.log('  ascii:', uaAscii, uaAscii.slice(0,4).map(extractAscii))
console.log('  utf16:', uaUtf, uaUtf.slice(0,4).map(extractUtf16))
