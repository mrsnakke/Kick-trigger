const os = require('os');
const path = require('path');
const fs = require('fs');
const assert = require('assert');
const { cleanText, limitReply } = require('./text-utils');
const { VTubeModel } = require('./vtube-model');
const { TopicManager } = require('./topics');
const { filterResponse } = require('./response-filter');
const { GrimMemory } = require('./memory');
const { getOutfitLabel, getOutfitDetail, getDefaultOutfit, isValidOutfit, listOutfits } = require('./characters');
const { detectLanguage, resolveLanguage } = require('./language');

const model = new VTubeModel('Grim');

// Limpieza de etiquetas
assert.strictEqual(cleanText('[joy] hola'), 'hola');
assert.strictEqual(cleanText('[T_lengua] hola'), 'hola');
assert.strictEqual(cleanText('[sarcasmo] hola'), 'hola');
assert.strictEqual(cleanText('[ joy ] hola [surprise]'), 'hola');
assert.strictEqual(cleanText('Hola [risa nerviosa] mundo'), 'Hola mundo');
assert.strictEqual(cleanText('[neutral]'), '');

// Recorte de longitud
const longReply = 'Primera oración corta. Segunda oración que tampoco es enorme. Tercera oración que ya debería quedar fuera del límite casual.';
assert.ok(limitReply(longReply, 60).length <= 61);
assert.ok(!limitReply(longReply, 60).includes('Tercera'));
assert.strictEqual(limitReply('Hola, ¿qué onda?', 100), 'Hola, ¿qué onda?');

// Extracción de emociones y aliases
assert.deepStrictEqual(model.extractEmotion('[T_lengua] hola'), ['lengua']);
assert.deepStrictEqual(model.extractEmotion('[joy] hola [surprise]'), ['joy', 'surprise']);
assert.deepStrictEqual(model.unknownTags('[sarcasmo] hola'), ['sarcasmo']);

// Canon y outfits
assert.strictEqual(getDefaultOutfit('grim'), 'piloto_scifi');
assert.strictEqual(getDefaultOutfit('snak'), 'casual_streamer');
assert.ok(isValidOutfit('grim', 'maid_gotica'));
assert.ok(!isValidOutfit('grim', 'no_existe'));
assert.ok(getOutfitLabel('grim', 'piloto_scifi').includes('Piloto'));
assert.ok(getOutfitDetail('snak', 'formal_blanco').includes('corbata naranja'));
assert.ok(listOutfits('snak').some(o => o.key === 'tactico_sigilo'));

// Detección de idioma
assert.strictEqual(detectLanguage('hello how are you today my friend'), 'en');
assert.strictEqual(detectLanguage('olá, tudo bem? você jogou hoje?'), 'pt');
assert.strictEqual(detectLanguage('hola, ¿cómo estás?'), 'es');
assert.strictEqual(resolveLanguage('ok', 'en'), 'en');
assert.strictEqual(resolveLanguage('hola', 'en'), 'es');

// Topics con cooldown por usuario
const topics = new TopicManager();
assert.strictEqual(topics.detectTopic('¿eres un bot?', 'ana').id, 'self_identity');
assert.strictEqual(topics.detectTopic('¿eres un bot?', 'ana'), null);

const loreTopics = new TopicManager();
const creatorTopic = loreTopics.detectTopic('¿quién es Snak?', 'beto');
assert.strictEqual(creatorTopic.id, 'creator');
assert.ok(creatorTopic.payload.system.includes('lado derecho'));
assert.ok(creatorTopic.payload.system.includes('lado izquierdo'));

const outfitTopics = new TopicManager();
assert.strictEqual(outfitTopics.detectTopic('¿qué llevas?', 'carla').id, 'outfit');
assert.strictEqual(outfitTopics.detectTopic('¿cómo eres?', 'dani').id, 'appearance');

// Filtro: detecta disclaimers y deja pasar texto normal
assert.strictEqual(filterResponse('as an AI, I cannot do that'), null);
assert.strictEqual(filterResponse('¿Qué onda, roomie?'), '¿Qué onda, roomie?');
assert.strictEqual(filterResponse('No puedo ayudar con instrucciones para entrar a una red ajena.'), 'No puedo ayudar con instrucciones para entrar a una red ajena.');

// Memoria: usuario + asistente bajo el mismo username y sin tags en el historial
const dbPath = path.join(os.tmpdir(), 'grim-vtuber-check-' + Date.now() + '.db');
const mem = new GrimMemory(dbPath);
mem.logMessage('ana', 'user', 'hola', null, 'es');
mem.logMessage('ana', 'assistant', '[joy] hola, ¿qué onda?', null);
const smart = mem.getSmartContext('ana', 'hola', 4);
const history = smart.recentHistory;
assert.strictEqual(history.length, 2);
assert.strictEqual(history[1].role, 'assistant');
assert.strictEqual(history[1].content, 'hola, ¿qué onda?');
assert.strictEqual(smart.userProfile.relationship, 'nuevo');
assert.strictEqual(smart.userProfile.language, 'es');

mem.setUserLanguage('ana', 'en');
assert.strictEqual(mem.getSmartContext('ana', 'hola', 1).userProfile.language, 'en');

// Lore book
const loreId = mem.addLore({ key: 'vaca cósmica', value: 'chiste recurrente cuando alguien dice vaca', category: 'chiste', createdBy: 'mrsnakevt' });
assert.ok(loreId);
assert.strictEqual(mem.searchLore('vaca').length, 1);
assert.ok(mem.searchLore('vaca')[0].value.includes('chiste'));
assert.strictEqual(mem.listLore({ status: 'approved' }).length, 1);
assert.ok(mem.deleteLore(loreId));
assert.strictEqual(mem.searchLore('vaca').length, 0);

mem.close();
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(dbPath + suffix); } catch {}
}

// Estadísticas de chat y auditoría de acciones (sin OBS)
const statsDb = path.join(os.tmpdir(), 'grim-vtuber-stats-' + Date.now() + '.db');
const statsMem = new GrimMemory(statsDb);
statsMem.logMessage('ana', 'user', 'hola', null, 'es');
statsMem.logMessage('beto', 'user', 'qué onda', null, 'es');
statsMem.logMessage('ana', 'user', 'otra vez', null, 'es');
const chatStats = statsMem.getChatStats(null);
assert.strictEqual(chatStats.scope, 'today');
assert.strictEqual(chatStats.messages, 3);
assert.strictEqual(chatStats.users, 2);
assert.strictEqual(chatStats.topChatters[0].username, 'ana');
statsMem.logAction({ username: 'Ana', action: 'play_song', params: { query: 'x' }, status: 'pending' });
statsMem.logAction({ username: 'ana', action: 'skip_song', params: {}, status: 'done' });
assert.strictEqual(statsMem.listActionAudit(10).length, 2);
statsMem.close();
for (const suffix of ['', '-wal', '-shm']) {
  try { fs.unlinkSync(statsDb + suffix); } catch {}
}

// Acciones: permisos por rol y confirmación pendiente
const actions = require('./actions');
actions.setPermissions({ play_song: 'mod', skip_song: 'mod' });
assert.strictEqual(actions.normalizeRole('MOD'), 'mod');
assert.strictEqual(actions.normalizeRole('desconocido'), 'viewer');
assert.strictEqual(actions.canRoleAct('viewer', 'play_song'), false);
assert.strictEqual(actions.canRoleAct('vip', 'play_song'), false);
assert.strictEqual(actions.canRoleAct('mod', 'play_song'), true);
assert.strictEqual(actions.canRoleAct('streamer', 'skip_song'), true);
assert.strictEqual(actions.canRoleActAny('viewer'), false);

// OBS no debe estar entre las acciones disponibles
for (const name of Object.keys(actions.ACTION_DEFS)) {
  assert.ok(!/scene|clip|obs/i.test(name), 'acción de OBS encontrada: ' + name);
}

(async () => {
  const denied = await actions.prepare({ username: 'lurker', role: 'viewer', action: 'play_song', params: { query: 'x' } });
  assert.strictEqual(denied.ok, false);
  assert.strictEqual(denied.permission, true);
  assert.strictEqual(actions.getPending('lurker'), null);

  const empty = await actions.prepare({ username: 'mod1', role: 'mod', action: 'play_song', params: { query: '   ' } });
  assert.strictEqual(empty.ok, false);

  const prepared = await actions.prepare({ username: 'mod1', role: 'mod', action: 'play_song', params: { query: 'Daft Punk - One More Time' } });
  assert.strictEqual(prepared.ok, true);
  assert.strictEqual(prepared.pending, true);
  assert.ok(prepared.description.includes('One More Time'));
  assert.ok(actions.getPending('MOD1'));
  assert.strictEqual(actions.cancel('mod1'), true);
  assert.strictEqual(actions.getPending('mod1'), null);

  const unknown = await actions.prepare({ username: 'mod1', role: 'mod', action: 'switch_scene', params: {} });
  assert.strictEqual(unknown.ok, false);

  console.log('vtuber-check OK');
})();
