// Parchea la URL del WebSocket del adapter para apuntar al host NUEVO de Edge
// (api.msedgeservices.com) manteniendo el token/version legacy (v1), que es el
// workaround conocido para el 403 general de octubre 2026.
//
// Uso: node patch-adapter-url.js "E:\Sapi5_v029\x64\NaturalVoiceSAPIAdapter.dll"
//
// Crea un backup .bak la primera vez. La cadena nueva es mas corta que la
// original, asi que rellena con \0 el resto (respeta el tamano original).

const fs = require('fs')
const path = require('path')

const dll = process.argv[2]
if (!dll) { console.error('Falta la ruta del DLL'); process.exit(1) }

const OLD_HOST = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
const NEW_HOST = 'wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1'

const buf = fs.readFileSync(dll)

// localizar el literal ancho (utf16le) que EMPIEZA con wss://speech.platform.bing.com
const startNeedle = Buffer.from(OLD_HOST.slice(0, 40), 'utf16le')
let start = buf.indexOf(startNeedle)
if (start < 0) {
  if (buf.includes(Buffer.from('api.msedgeservices.com', 'utf16le'))) {
    console.log('Ya estaba parcheado (usa ' + NEW_HOST + '). Nada que hacer.')
    process.exit(0)
  }
  console.error('No se encontro la URL antigua (formato inesperado).')
  process.exit(2)
}

// extraer la cadena completa (hasta el null wchar)
let end = start
while (end + 1 < buf.length && !(buf[end] === 0 && buf[end + 1] === 0)) end += 2
const oldStr = buf.toString('utf16le', start, end)
const oldLen = oldStr.length

// construir la nueva URL
let newStr = oldStr
  .replace('wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1', NEW_HOST)
  .replace('TrustedClientToken=', 'Ocp-Apim-Subscription-Key=')

console.log('start offset :', start)
console.log('old length   :', oldLen)
console.log('old          :', oldStr)
console.log('new          :', newStr)
console.log('new length   :', newStr.length)

if (newStr.length > oldLen) {
  console.error('ERROR: la nueva cadena es mas larga que la original; no cabria.')
  process.exit(3)
}

// backup
const bak = dll + '.bak'
if (!fs.existsSync(bak)) { fs.copyFileSync(dll, bak); console.log('backup creado:', bak) }
else { console.log('backup ya existe:', bak) }

// escribir la nueva cadena + null + relleno
const newBuf = Buffer.from(newStr, 'utf16le')
newBuf.copy(buf, start)
// resto hasta oldLen: null wchar + ceros
const totalBytes = oldLen * 2 + 2
buf.fill(0, start + newBuf.length, start + totalBytes)

fs.writeFileSync(dll, buf)
console.log('PARCHADO OK. Bytes escritos:', newBuf.length, 'rellenados:', totalBytes - newBuf.length)
