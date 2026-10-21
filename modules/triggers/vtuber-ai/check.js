const os = require('os');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const { cleanText } = require('./text-utils');
const { VTubeModel } = require('./vtube-model');
const { TopicManager } = require('./topics');
const { filterResponse } = require('./response-filter');
const { GrimMemory } = require('./memory');

const model = new VTubeModel('Grim');

// Limpieza de etiquetas
assert.strictEqual(cleanText('[joy] hola'), 'hola');
assert.strictEqual(cleanText('[T_lengua] hola'), 'hola');
assert.strictEqual(cleanText('[sarcasmo] hola'), 'hola');
assert.strictEqual(cleanText('[ joy ] hola [surprise]'), 'hola');
assert.strictEqual(cleanText('Hola [risa nerviosa] mundo'), 'Hola mundo');
assert.strictEqual(cleanText('[neutral]'), '');

// Extracción de emociones y aliases
assert.deepStrictEqual(model.extractEmotion('[T_lengua] hola'), ['lengua']);
assert.deepStrictEqual(model.extractEmotion('[joy] hola [surprise]'), ['joy', 'surprise']);
assert.deepStrictEqual(model.unknownTags('[sarcasmo] hola'), ['sarcasmo']);

// Topics con cooldown por usuario
const topics = new TopicManager();
assert.strictEqual(topics.detectTopic('¿eres un bot?', 'ana').id, 'self_identity');
assert.strictEqual(topics.detectTopic('¿eres un bot?', 'ana'), null);

// Filtro: detecta disclaimers y deja pasar texto normal
assert.strictEqual(filterResponse('as an AI, I cannot do that'), null);
assert.strictEqual(filterResponse('¿Qué onda, roomie?'), '¿Qué onda, roomie?');

// Memoria: usuario + asistente bajo el mismo username y sin tags en el historial
const dbPath = path.join(os.tmpdir(), 'grim-vtuber-check-' + Date.now() + '.db');
const mem = new GrimMemory(dbPath);
mem.logMessage('ana', 'user', 'hola', null);
mem.logMessage('ana', 'assistant', '[joy] hola, ¿qué onda?', null);
const history = mem.getSmartContext('ana', 'hola', 4).recentHistory;
assert.strictEqual(history.length, 2);
assert.strictEqual(history[1].role, 'assistant');
assert.strictEqual(history[1].content, 'hola, ¿qué onda?');
mem.close();
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(dbPath + suffix); } catch {}
}

console.log('vtuber-check OK');
