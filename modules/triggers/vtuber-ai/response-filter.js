// Red de seguridad: detecta respuestas que rompen el personaje (disclaimers de IA/asistente).
// Ya no devuelve una frase fija: index.js reintenta una vez en personaje.

const BLOCKED_PATTERNS = [
  /as an ai\b/i,
  /i'?m an ai\b/i,
  /i am an ai\b/i,
  /as a language model\b/i,
  /i'?m a language model\b/i,
  /as an assistant\b/i,
  /i'?m an assistant\b/i,
  /como (?:una )?ia\b/i,
  /como inteligencia artificial\b/i,
  /soy una ia\b/i,
  /soy un modelo de lenguaje\b/i,
  /no puedo ayudar con eso\b/i,
  /no puedo asistir con eso\b/i,
  /i can'?t help with that\b/i,
  /i can'?t assist with that\b/i,
  /i need to decline\b/i,
  /debo declinar\b/i,
  /no puedo generar contenido\b/i,
  /i can'?t generate\b/i,
];

function findBlockedPattern(text) {
  if (!text) return null;
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(text)) return pattern;
  }
  return null;
}

function filterResponse(text) {
  if (!text) return text;
  const pattern = findBlockedPattern(text);
  if (!pattern) return text;
  console.warn('[VTUBER-AI] Respuesta fuera de personaje detectada:', pattern.source);
  return null;
}

module.exports = { filterResponse, findBlockedPattern, BLOCKED_PATTERNS };
