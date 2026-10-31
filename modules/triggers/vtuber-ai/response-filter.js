// Detecta disclaimers mecánicos de IA/asistente sin bloquear negativas de seguridad.
// index.js reintenta una vez si la respuesta rompe el personaje.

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
