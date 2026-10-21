const fs = require('fs');
const path = require('path');
const { extractBracketTags, cleanText } = require('./text-utils');

// Las claves ya están normalizadas (minúsculas, sin acentos, espacios como "_").
const EMOTION_ALIASES = {
  happy: 'joy',
  alegria: 'joy',
  feliz: 'joy',
  sad: 'sadness',
  triste: 'sadness',
  tristeza: 'sadness',
  angry: 'anger',
  enojada: 'anger',
  enojado: 'anger',
  enojo: 'anger',
  rabia: 'anger',
  sorpresa: 'surprise',
  sonrojo: 'blush',
  verguenza: 'blush',
  pena: 'blush',
  tongue: 'lengua',
  t_lengua: 'lengua',
  neutral: 'neutral',
};

function normalizeTag(tag) {
  return String(tag || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, '_');
}

class VTubeModel {
  constructor(modelName, dictPath) {
    this.modelName = modelName;
    this.dictPath = dictPath || path.join(__dirname, 'model_dict.json');
    this.emotionMap = {};
    this._load();
  }

  _load() {
    const raw = fs.readFileSync(this.dictPath, 'utf-8');
    const models = JSON.parse(raw);
    const model = models.find(m => m.name === this.modelName);
    if (!model) throw new Error(`Modelo "${this.modelName}" no encontrado en ${this.dictPath}`);
    this.emotionMap = model.emotionMap || {};
  }

  resolveEmotion(tag) {
    const key = normalizeTag(tag);
    // Las claves del diccionario se comparan sin acentos ni espacios.
    const direct = Object.keys(this.emotionMap).find(e => normalizeTag(e) === key);
    if (direct) return direct;
    const alias = EMOTION_ALIASES[key];
    if (alias && this.emotionMap[alias] !== undefined) return alias;
    return null;
  }

  extractEmotion(text) {
    const found = [];
    for (const tag of extractBracketTags(text)) {
      const emotion = this.resolveEmotion(tag);
      if (emotion && !found.includes(emotion)) found.push(emotion);
    }
    return found;
  }

  unknownTags(text) {
    return extractBracketTags(text)
      .filter(tag => !this.resolveEmotion(tag))
      .filter((tag, index, all) => all.indexOf(tag) === index);
  }

  removeEmotion(text) {
    return cleanText(text);
  }

  expressionFile(emotion) {
    return this.emotionMap[emotion] || null;
  }

  get emotions() {
    return Object.keys(this.emotionMap).filter(e => this.emotionMap[e]);
  }
}

module.exports = { VTubeModel, EMOTION_ALIASES, normalizeTag };
