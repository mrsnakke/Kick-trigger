// Detección ligera de idioma para respuestas uno a uno.
// No pretende ser un detector perfecto: solo decide si el mensaje es mayoritariamente
// español, inglés o portugués. Si hay empate o poca señal, gana español.
const LANGUAGE_NAMES = { es: 'español', en: 'inglés', pt: 'portugués' };
const SUPPORTED = new Set(Object.keys(LANGUAGE_NAMES));

const STOPWORDS_ES = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'que', 'de', 'en', 'y', 'a',
  'es', 'se', 'no', 'por', 'con', 'para', 'como', 'pero', 'si', 'yo', 'tu', 'su', 'me',
  'te', 'le', 'lo', 'del', 'al', 'mas', 'muy', 'todo', 'nada', 'algo', 'cuando', 'esto',
  'esta', 'este', 'eso', 'esa', 'ese', 'porque', 'tambien', 'tienes', 'eres', 'estas',
  'estoy', 'quiero', 'puedes', 'hola', 'gracias', 'bien', 'mal', 'que', 'como', 'donde',
  'cuando', 'quien', 'porque', 'chido', 'guey', 'wey', 'orale', 'jaja', 'jajaja', 'verga',
  'neta', 'padre', 'madre', 'chamba', 'morra', 'morro', 'sale', 'va', 'ahorita', 'luego',
  'hoy', 'ayer', 'manana', 'noche', 'dia', 'amigo', 'amiga', 'hermano', 'hermana', 'compadre',
]);

const STOPWORDS_EN = new Set([
  'the', 'and', 'for', 'you', 'your', 'are', 'is', 'was', 'were', 'have', 'has', 'not',
  'with', 'this', 'that', 'what', 'how', 'why', 'where', 'when', 'who', 'from', 'they',
  'them', 'will', 'would', 'can', 'could', 'should', 'about', 'just', 'like', 'very',
  'too', 'hello', 'hi', 'hey', 'thanks', 'thank', 'please', 'because', 'there', 'here',
  'dont', 'im', 'ive', 'its', 'youre', 'thats', 'cant', 'wont', 'didnt', 'doesnt', 'isnt',
  'wasnt', 'good', 'bad', 'nice', 'cool', 'really', 'much', 'many', 'some', 'any', 'all',
  'one', 'two', 'yes', 'yeah', 'nope', 'lol', 'lmao', 'bro', 'dude', 'man', 'girl', 'boy',
  'today', 'yesterday', 'tomorrow', 'night', 'day', 'friend', 'stream', 'game', 'games',
]);

const STOPWORDS_PT = new Set([
  'nao', 'voce', 'voces', 'uma', 'um', 'os', 'as', 'do', 'da', 'dos', 'das', 'em', 'com',
  'para', 'por', 'que', 'e', 'sou', 'esta', 'estou', 'muito', 'obrigado', 'obrigada',
  'tambem', 'mas', 'como', 'quando', 'onde', 'quem', 'porque', 'isso', 'isto', 'esse',
  'essa', 'aquele', 'aquela', 'meu', 'minha', 'seu', 'sua', 'nos', 'eles', 'elas', 'bom',
  'boa', 'tudo', 'nada', 'agora', 'depois', 'hoje', 'amanha', 'coracao', 'legal', 'beleza',
  'moleque', 'mano', 'cara', 'jogo', 'jogar', 'jogando', 'live', 'chat', 'muito', 'pouco',
  'ola',
]);

// Palabras que por sí solas ya identifican el idioma aunque el mensaje sea muy corto.
const STRONG_ES = new Set(['hola', 'gracias', 'guey', 'wey', 'orale', 'chido', 'neta', 'chamba', 'morra', 'morro', 'ahorita', 'verga']);
const STRONG_EN = new Set(['hello', 'hi', 'hey', 'thanks', 'please', 'yeah', 'lol', 'lmao']);
const STRONG_PT = new Set(['ola', 'obrigado', 'obrigada', 'voce', 'nao', 'tudo', 'beleza']);

function normalizeWords(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function rawText(text) {
  return String(text || '');
}

function analyzeLanguage(text) {
  const words = normalizeWords(text);
  const scores = { es: 0, en: 0, pt: 0 };

  for (const word of words) {
    // El orden importa: las palabras compartidas suman a español primero.
    if (STOPWORDS_ES.has(word)) scores.es++;
    else if (STOPWORDS_EN.has(word)) scores.en++;
    else if (STOPWORDS_PT.has(word)) scores.pt++;
    if (STRONG_ES.has(word)) scores.es++;
    if (STRONG_EN.has(word)) scores.en++;
    if (STRONG_PT.has(word)) scores.pt++;
  }

  const raw = rawText(text);
  if (/[¿¡ñ]/i.test(raw)) scores.es += 2;
  if (/[ãõç]/i.test(raw)) scores.pt += 2;
  if (/\b(don't|can't|won't|i'm|you're|it's|that's|didn't|doesn't|isn't|wasn't)\b/i.test(raw)) scores.en += 2;

  const ordered = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [code, score] = ordered[0];
  const second = ordered[1][1];

  if (score < 2) return { code: 'es', scores, confident: false };
  if (score === second) return { code: 'es', scores, confident: false };
  return { code, scores, confident: true };
}

function detectLanguage(text) {
  return analyzeLanguage(text).code;
}

function resolveLanguage(text, preferred) {
  const analysis = analyzeLanguage(text);
  if (analysis.confident) return analysis.code;
  const pref = String(preferred || '').toLowerCase();
  return SUPPORTED.has(pref) ? pref : 'es';
}

function languageName(code) {
  return LANGUAGE_NAMES[code] || LANGUAGE_NAMES.es;
}

// Solo se inyecta cuando la respuesta debe salir en otro idioma.
// Así el resto del canal, los mensajes proactivos y los eventos siguen en español.
function languageContext(text, preferred) {
  const code = resolveLanguage(text, preferred);
  if (code === 'es') return '';
  return '\n\nIdioma de esta respuesta: ' + languageName(code) + '. El usuario escribió mayoritariamente en ' +
    languageName(code) + '. Responde en ese idioma solo a esta persona, manteniendo tu personalidad, tu lore y estas reglas. ' +
    'No cambies el idioma de otros usuarios, de los mensajes proactivos ni de los eventos públicos.';
}

function canUseTts(code) {
  // Las voces SAPI actuales (Dalia, Sabina, etc.) son solo en español.
  return !code || code === 'es';
}

module.exports = {
  LANGUAGE_NAMES,
  analyzeLanguage,
  detectLanguage,
  resolveLanguage,
  languageName,
  languageContext,
  canUseTts,
};
