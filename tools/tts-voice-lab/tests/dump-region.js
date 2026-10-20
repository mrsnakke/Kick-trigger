// Vuelca las cadenas (ascii y utf16) en una region del DLL
const fs = require('fs')
const dll = process.argv[2]
const from = parseInt(process.argv[3], 10)
const to = parseInt(process.argv[4], 10)
const buf = fs.readFileSync(dll)

function dumpUtf16(off) {
  let end = off
  while (end + 1 < buf.length && !(buf[end] === 0 && buf[end + 1] === 0)) end += 2
  return buf.toString('utf16le', off, end)
}
function dumpAscii(off) {
  let end = off
  while (end < buf.length && buf[end] !== 0) end++
  return buf.toString('latin1', off, end)
}

console.log('--- UTF16 strings in', from, '..', to, '---')
let i = from
while (i < to) {
  // detectar inicio de cadena utf16: byte par imprimible y anterior es 0
  const printable = buf[i] >= 0x20 && buf[i] < 0x7f
  const prevZero = i === 0 || buf[i - 1] === 0
  if (printable && prevZero && buf[i + 1] === 0) {
    const s = dumpUtf16(i)
    if (s.length >= 3) {
      console.log('  @' + i + ' (len ' + s.length + ', bytes ' + (s.length * 2 + 2) + '): ' + s)
      i += Math.max(2, s.length * 2 + 2)
      continue
    }
  }
  i += 2
}

console.log('\n--- ASCII strings in', from, '..', to, '---')
for (let p = from; p < to; p++) {
  const printable = buf[p] >= 0x20 && buf[p] < 0x7f
  const prevZero = p === 0 || buf[p - 1] === 0
  if (printable && prevZero) {
    const s = dumpAscii(p)
    if (s.length >= 6) {
      console.log('  @' + p + ' (len ' + s.length + '): ' + s)
      p += s.length
    }
  }
}
