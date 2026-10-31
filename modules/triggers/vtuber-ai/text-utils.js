// Limpieza de texto del bot: quita etiquetas de emoción/contexto y normaliza espacios.
// Los tags válidos se resuelven en vtube-model.js; aquí solo se limpia lo que va al chat/TTS.

const TAG_RE = /\[\s*([\p{L}\p{N}_-]{1,30}(?:\s+[\p{L}\p{N}_-]{1,30}){0,2})\s*\]/gu;
// También cubre bloques internos que el modelo pudiera copiar, ej. [HORA ACTUAL: ...]
const INTERNAL_BLOCK_RE = /\[\s*[^\[\]]{2,120}:[^\[\]]{0,120}\]/gu;

function extractBracketTags(text) {
  const out = [];
  if (!text) return out;
  const re = new RegExp(TAG_RE.source, 'gu');
  let match;
  while ((match = re.exec(String(text))) !== null) {
    out.push(match[1].trim());
  }
  return out;
}

function stripBracketTags(text) {
  if (!text) return '';
  return String(text)
    .replace(INTERNAL_BLOCK_RE, ' ')
    .replace(TAG_RE, ' ');
}

function cleanText(text) {
  let value = stripBracketTags(text);
  value = value
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  value = value.replace(/^[,.;:]+/, '').trim();
  return value;
}

function firstWords(text, count = 4) {
  return cleanText(text)
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, count)
    .join(' ');
}

// Recorte duro para que una respuesta casual no se convierta en un párrafo.
// Prefiere terminar en el último punto/cierre antes del límite.
function limitReply(text, maxChars = 320) {
  const value = cleanText(text);
  if (!value) return '';
  const max = Math.max(20, Number(maxChars) || 320);
  if (value.length <= max) return value;

  const window = value.slice(0, max + 1);
  const sentenceEnd = Math.max(
    window.lastIndexOf('. '),
    window.lastIndexOf('! '),
    window.lastIndexOf('? '),
    window.lastIndexOf('.\n'),
    window.lastIndexOf('!\n'),
    window.lastIndexOf('?\n')
  );
  if (sentenceEnd >= Math.floor(max * 0.45)) {
    return window.slice(0, sentenceEnd + 1).trim();
  }

  let cut = value.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace >= Math.floor(max * 0.6)) cut = cut.slice(0, lastSpace);
  cut = cut.replace(/[\s,;:.\-–—]+$/, '').trim();
  return cut ? cut + '…' : value.slice(0, max).trim();
}

module.exports = { extractBracketTags, stripBracketTags, cleanText, firstWords, limitReply };
