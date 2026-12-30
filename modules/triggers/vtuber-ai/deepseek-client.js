const OpenAI = require('openai');
const vision = require('../iA Vision/server');

const VISION_PROMPT = 'Analiza la captura para ayudar a Grim a responder en español. Contesta primero el enfoque indicado y limita la descripción a uno o dos detalles visibles que sean relevantes. Si no hay un enfoque, resume brevemente la pantalla principal. Lee texto solo si es importante para la pregunta. No narres toda la pantalla, no describas ventanas o datos privados que no vengan al caso y no inventes lo que no se alcanza a ver. Separa claramente una observación de una deducción y di si algo no es legible o no se puede identificar con seguridad.';

// deepseek-flash es el alias vigente de DeepSeek-V4.1-Flash-1017 (2026-10-17).
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';

// DeepSeek Search & Fetch API. Usa la misma API key del modelo.
const DEEPSEEK_SEARCH_URL = 'https://api.deepseek.com/v1/tools/search';
const DEEPSEEK_FETCH_URL = 'https://api.deepseek.com/v1/tools/fetch';
const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';
const MAX_SEARCHES_PER_MESSAGE = 1;
const MAX_FETCHES_PER_MESSAGE = 1;
const MAX_LORE_WRITES_PER_MESSAGE = 1;
const SEARCH_TIMEOUT_MS = 8000;
const FETCH_TIMEOUT_MS = 12000;
const TAVILY_TIMEOUT_MS = 8000;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 120;
const RETRYABLE = new Set([408, 429, 500, 502, 503, 504]);

const searchCache = new Map();

function short(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? value.slice(0, max).trimEnd() + '…' : value;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function cacheGet(key) {
  const hit = searchCache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expires) {
    searchCache.delete(key);
    return undefined;
  }
  return hit.value;
}

function cacheSet(key, value, ttl = CACHE_TTL_MS) {
  if (searchCache.size >= CACHE_MAX) {
    const oldest = searchCache.keys().next().value;
    if (oldest) searchCache.delete(oldest);
  }
  searchCache.set(key, { value, expires: Date.now() + ttl });
}

async function requestJson(url, options, timeoutMs, label) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const raw = await res.text();
    if (!res.ok) {
      const err = new Error(label + ' HTTP ' + res.status + (raw ? ': ' + short(raw, 300) : ''));
      err.status = res.status;
      throw err;
    }
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error(label + ' devolvió una respuesta que no es JSON');
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      const err = new Error(label + ' agotó el tiempo de espera (' + timeoutMs + ' ms)');
      err.status = 408;
      throw err;
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function withRetries(fn, label) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn();
    } catch (e) {
      lastError = e;
      if ((!RETRYABLE.has(e.status) && e.status !== undefined) || attempt === 2) break;
      const wait = 300 * Math.pow(2, attempt);
      console.warn('[VTUBER-AI] ' + label + ' falló (' + e.status + '); reintento en ' + wait + 'ms');
      await sleep(wait);
    }
  }
  throw lastError;
}

function cleanQuestion(text) {
  let value = String(text || '')
    .replace(/\[[^\[\]]{1,140}\]/g, ' ')
    .replace(/Contexto interno:[\s\S]*$/i, ' ')
    .replace(/^\s*[A-Za-z0-9_.-]{1,32}\s*:\s+/, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return short(value, 128);
}

function appendSearchOperators(query, language, question) {
  let value = short(query, 96);
  if (!/\blang:/i.test(value)) {
    const lang = ['es', 'en', 'pt'].includes(language) ? language : 'es';
    value += ' lang:' + lang;
  }
  const needsFresh = /noticias?|hoy|ayer|reciente|ultim|últim|actual|precio|estreno|lanza|versi[oó]n|202[4-9]/i.test(question || query);
  if (needsFresh && !/\b(after|before):/i.test(value)) {
    const after = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    value += ' after:' + after;
  }
  return short(value, 128);
}

function normalizeResults(rawResults) {
  const results = (Array.isArray(rawResults) ? rawResults : [])
    .filter(r => r && r.url)
    .map(r => ({
      title: r.title || 'Sin título',
      url: r.url,
      summary: r.summary || r.snippet || r.content || '',
      site: r.site_name || '',
      date: r.date || null,
      score: typeof r.rerank_score === 'number' ? r.rerank_score : null,
      authority: typeof r.authority === 'number' ? r.authority : -1,
    }));

  // La documentación considera 1.5+ resultado de alta calidad. Si todo queda por
  // debajo, devolvemos los mejores igualmente para no dejar al modelo sin datos.
  const highQuality = results.filter(r => r.score == null || r.score >= 1.5);
  const kept = highQuality.length ? highQuality : results;

  return kept.sort((a, b) => {
    const scoreA = a.score == null ? 0 : a.score;
    const scoreB = b.score == null ? 0 : b.score;
    if (scoreB !== scoreA) return scoreB - scoreA;
    return (b.authority || -1) - (a.authority || -1);
  });
}

function formatResults(results) {
  return results.slice(0, 5).map((r, index) => {
    const meta = [];
    if (r.site) meta.push(r.site);
    if (r.date) meta.push(r.date.slice(0, 10));
    if (r.score != null) meta.push('relevancia ' + r.score.toFixed(1));
    if (r.authority >= 0) meta.push('autoridad ' + r.authority);
    const header = (index + 1) + '. ' + r.title + (meta.length ? ' (' + meta.join(' · ') + ')' : '');
    return header + '\n' + r.url + '\n' + short(r.summary, 850);
  }).join('\n\n');
}

async function searchWithDeepSeek(apiKey, query, question, opts) {
  const language = opts && opts.language;
  const finalQuery = appendSearchOperators(query, language, question);
  const cleanQ = cleanQuestion(question);
  const cacheKey = 'search|' + finalQuery + '|' + cleanQ;
  const cached = cacheGet(cacheKey);
  if (cached !== undefined) return cached;

  const data = await withRetries(async () => {
    const body = { query: finalQuery, count: 5, need_content: false };
    if (cleanQ) body.ori_question = cleanQ;
    return requestJson(DEEPSEEK_SEARCH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
      },
      body: JSON.stringify(body),
    }, SEARCH_TIMEOUT_MS, 'DeepSeek Search');
  }, 'DeepSeek Search');

  const results = normalizeResults(data.results);
  if (!results.length) {
    cacheSet(cacheKey, null, 60 * 1000);
    return null;
  }
  const text = formatResults(results);
  cacheSet(cacheKey, text);
  return text;
}

async function fetchWithDeepSeek(apiKey, url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('La URL no es válida');
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('Solo puedo abrir enlaces HTTP o HTTPS');

  const cacheKey = 'fetch|' + parsed.href;
  const cached = cacheGet(cacheKey);
  if (cached !== undefined) return cached;

  const data = await withRetries(async () => requestJson(DEEPSEEK_FETCH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + apiKey,
    },
    body: JSON.stringify({ url: parsed.href }),
  }, FETCH_TIMEOUT_MS, 'DeepSeek Fetch'), 'DeepSeek Fetch');

  const content = short(data.content, 3500);
  if (!content) return null;
  const text = 'PÁGINA: ' + (data.title || parsed.href) + '\n' + content;
  cacheSet(cacheKey, text, 10 * 60 * 1000);
  return text;
}

async function searchWithTavily(searchApiKey, query) {
  const data = await requestJson(TAVILY_SEARCH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: searchApiKey,
      query,
      search_depth: 'basic',
      include_answer: true,
      max_results: 5,
    }),
  }, TAVILY_TIMEOUT_MS, 'Tavily');
  if (data.answer) return String(data.answer);
  if (data.results?.length) {
    return data.results.map((r, index) =>
      (index + 1) + '. ' + (r.title || 'Sin título') + '\n' + (r.url || '') + '\n' + short(r.content, 850)
    ).join('\n\n');
  }
  return null;
}

function createDeepSeekClient(apiKey, searchApiKey, services) {
  if (!apiKey) throw new Error('VTUBER_API_KEY no configurada');

  const client = new OpenAI({
    apiKey,
    baseURL: 'https://api.deepseek.com',
    maxRetries: 3,
    fetch: (url, init) => fetch(url, init),
  });

  const memory = services ? services.memory : null;
  const embedder = services ? services.embedder : null;
  const actions = services ? services.actions : null;
  const getStreamStats = services ? services.getStreamStats : null;
  const getCurrentSong = services ? services.getCurrentSong : null;

  async function executeToolCall(toolCall, ctx) {
    const name = toolCall.function.name;

    if (name === 'web_search') {
      let query;
      try {
        ({ query } = JSON.parse(toolCall.function.arguments));
      } catch {
        return 'La búsqueda llegó sin una consulta válida.';
      }
      if (!query || typeof query !== 'string') return 'La búsqueda llegó sin una consulta válida.';
      if (ctx.searchCount >= MAX_SEARCHES_PER_MESSAGE) {
        return 'Ya usaste el máximo de búsquedas para este mensaje. Responde con lo que encontraste o con lo que sabes.';
      }
      ctx.searchCount++;

      // 1) API oficial de DeepSeek (recomendada). 2) Tavily como respaldo opcional.
      try {
        const result = await searchWithDeepSeek(apiKey, query, ctx.question, { language: ctx.language });
        if (result) return result;
      } catch (e) {
        console.warn('[VTUBER-AI] DeepSeek Search falló, probando respaldo:', e.message);
      }

      if (searchApiKey) {
        try {
          const result = await searchWithTavily(searchApiKey, query);
          if (result) return result;
        } catch (e) {
          console.warn('[VTUBER-AI] Tavily falló:', e.message);
        }
      }

      return 'No se encontraron resultados.';
    }

    if (name === 'web_fetch') {
      let url;
      try {
        ({ url } = JSON.parse(toolCall.function.arguments));
      } catch {
        return 'El enlace llegó incompleto.';
      }
      if (!url || typeof url !== 'string') return 'El enlace llegó incompleto.';
      if (ctx.fetchCount >= MAX_FETCHES_PER_MESSAGE) {
        return 'Ya abriste el máximo de páginas para este mensaje. Responde con lo que ya tienes.';
      }
      ctx.fetchCount++;
      try {
        const content = await fetchWithDeepSeek(apiKey, url);
        return content || 'No pude extraer contenido útil de esa página.';
      } catch (e) {
        return 'No pude abrir la página: ' + e.message;
      }
    }

    if (name === 'get_current_time') {
      const now = new Date();
      return new Intl.DateTimeFormat('es-MX', {
        timeZone: 'America/Tijuana',
        dateStyle: 'full',
        timeStyle: 'long',
        hour12: false,
      }).format(now);
    }

    if (name === 'take_screenshot') {
      try {
        const { focus = '' } = JSON.parse(toolCall.function.arguments || '{}');
        const prompt = VISION_PROMPT + (focus ? ' Contexto de lo que se pregunta o quiere verificar: ' + focus : '');
        const description = await vision.analyze(apiKey, prompt);
        return 'ESTO ES LO QUE VES AHORA EN PANTALLA:\n' + description;
      } catch (e) {
        return 'No pude capturar o analizar la pantalla: ' + e.message;
      }
    }

    if (name === 'get_running_apps') {
      try {
        const apps = await vision.getRunningApps();
        if (!apps.length) return 'No hay aplicaciones con ventana abierta detectadas.';
        return 'APLICACIONES ABIERTAS EN EL PC:\n' + apps.map(a => '- ' + a.name + ': "' + a.title + '"').join('\n');
      } catch (e) {
        return 'No pude obtener la lista de aplicaciones: ' + e.message;
      }
    }

    if (name === 'search_memory' && memory) {
      try {
        const { query, only_username = '', since_days } = JSON.parse(toolCall.function.arguments);
        const res = await memory.searchMemory(query, {
          username: only_username || ctx.username || null,
          sinceDays: since_days || null,
          embedder,
          limit: 8,
        });
        if (!res.results.length) return 'No encontré nada relacionado en mis recuerdos.';
        return 'RECUERDOS ENCONTRADOS (usa esto si responde sobre la persona/tema):\n' + res.text;
      } catch (e) {
        return 'Error buscando en memoria: ' + e.message;
      }
    }

    if (name === 'remember_memory' && memory) {
      try {
        const { subject, predicate, object, confidence } = JSON.parse(toolCall.function.arguments);
        memory.rememberMemory({ subject, predicate, object, confidence, sourceUser: ctx.username });
        return 'Guardado en memoria a largo plazo.';
      } catch (e) {
        return 'Error guardando en memoria: ' + e.message;
      }
    }

    if (name === 'search_lore' && memory && typeof memory.searchLore === 'function') {
      try {
        const { query } = JSON.parse(toolCall.function.arguments);
        const rows = memory.searchLore(query, { limit: 5 });
        if (!rows.length) return 'No hay lore guardado sobre eso.';
        return 'LORE DEL STREAM:\n' + rows.map(r => '- ' + r.key + ': ' + r.value).join('\n');
      } catch (e) {
        return 'Error buscando lore: ' + e.message;
      }
    }

    if (name === 'remember_lore' && memory && typeof memory.addLore === 'function') {
      if (ctx.loreWrites >= MAX_LORE_WRITES_PER_MESSAGE) {
        return 'Ya guardaste el máximo de lore para este mensaje.';
      }
      try {
        const { key, value, category } = JSON.parse(toolCall.function.arguments);
        if (!key || !value) return 'El lore llegó incompleto.';
        ctx.loreWrites++;
        memory.addLore({
          key,
          value,
          category: category || 'lore',
          confidence: 0.9,
          createdBy: ctx.username,
          status: ctx.canWriteLore ? 'approved' : 'pending',
          source: 'llm',
        });
        return ctx.canWriteLore
          ? 'Lore guardado.'
          : 'Lore guardado en la cola de revisión para que el streamer o un mod lo apruebe.';
      } catch (e) {
        return 'Error guardando lore: ' + e.message;
      }
    }

    if (name === 'get_stream_stats' && typeof getStreamStats === 'function') {
      try {
        const stats = await getStreamStats();
        const parts = [];
        if (stats.botUptimeMinutes != null) parts.push('Bot encendido: ' + stats.botUptimeMinutes + ' min');
        if (stats.streamStartedAt) parts.push('Stream desde: ' + stats.streamStartedAt);
        if (stats.livePlatforms && stats.livePlatforms.length) parts.push('Plataformas: ' + stats.livePlatforms.join(', '));
        if (stats.chat) {
          parts.push('Chat (' + stats.chat.scope + '): ' + stats.chat.messages + ' mensajes de ' + stats.chat.users + ' personas');
          if (stats.chat.topChatters && stats.chat.topChatters.length) {
            parts.push('Más activos: ' + stats.chat.topChatters.slice(0, 3).map(u => u.username + ' (' + u.count + ')').join(', '));
          }
        }
        if (stats.currentSong) {
          parts.push('Canción actual: ' + (stats.currentSong.title || 'desconocida') +
            (stats.currentSong.artist ? ' — ' + stats.currentSong.artist : '') +
            (stats.currentSong.paused ? ' (en pausa)' : ''));
        }
        if (!parts.length) return 'No hay estadísticas disponibles todavía.';
        return 'ESTADÍSTICAS DEL STREAM (solo lectura):\n- ' + parts.join('\n- ');
      } catch (e) {
        return 'No pude leer las estadísticas: ' + e.message;
      }
    }

    if (name === 'get_current_song' && typeof getCurrentSong === 'function') {
      try {
        const song = await getCurrentSong();
        if (!song) return 'No hay ninguna canción sonando ahora mismo.';
        return 'CANCIÓN ACTUAL: ' + (song.title || 'desconocida') +
          (song.artist ? ' — ' + song.artist : '') +
          (song.paused ? ' (en pausa)' : '');
      } catch (e) {
        return 'No pude consultar la canción: ' + e.message;
      }
    }

    if ((name === 'play_song' || name === 'skip_song') && actions) {
      let params = {};
      try {
        params = JSON.parse(toolCall.function.arguments || '{}');
      } catch {
        return 'La acción llegó incompleta.';
      }
      try {
        const result = await actions.prepare({
          username: ctx.username,
          role: ctx.role,
          action: name,
          params,
        });
        if (!result.ok) return result.error || 'No pude preparar esa acción.';
        return 'ACCIÓN PREPARADA, AÚN NO EJECUTADA: ' + result.description +
          '. Pide a ' + (ctx.username || 'la persona') + ' que confirme con "sí" o cancele con "no". ' +
          'No digas que ya está hecha.';
      } catch (e) {
        return 'No pude preparar la acción: ' + e.message;
      }
    }

    return 'Función "' + name + '" no disponible.';
  }

  function toUsage(u) {
    return {
      prompt: u?.prompt_tokens ?? 0,
      completion: u?.completion_tokens ?? 0,
      total: u?.total_tokens ?? 0,
      cacheHit: u?.prompt_cache_hit_tokens ?? 0,
    };
  }

  return {
    async searchRecentTopics() {
      const after = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
      const query = 'tendencias videojuegos anime VTubers noticias recientes lang:es after:' + after + ' -rumor -acusación';
      try {
        const results = await searchWithDeepSeek(apiKey, query, 'Temas recientes y verificables para conversar en un stream', { language: 'es' });
        if (results) return results;
      } catch (e) {
        console.warn('[VTUBER-AI] DeepSeek Search para charla proactiva falló:', e.message);
      }

      if (searchApiKey) {
        try {
          const results = await searchWithTavily(searchApiKey, query);
          if (results) return results;
        } catch (e) {
          console.warn('[VTUBER-AI] Tavily para charla proactiva falló:', e.message);
        }
      }

      throw new Error('No se encontraron temas actuales verificables');
    },

    async complete({ messages, temperature = 1.3, maxTokens = 512, userId, userName = null, noTools = false, language = 'es', role = 'viewer', canWriteLore = false }) {
      const tools = [
        {
          type: 'function',
          function: {
            name: 'web_search',
            description: 'Busca información actualizada en internet. Úsala SOLO cuando la respuesta dependa de datos recientes, verificables o que no están en tu conocimiento (noticias, precios, versiones, eventos). No la uses para charla casual, opiniones, albures, preguntas de cultura general que ya sabes, ni para “por si acaso”. Máximo una búsqueda por mensaje.',
            parameters: {
              type: 'object',
              properties: {
                query: { type: 'string', description: 'La consulta de búsqueda' },
              },
              required: ['query'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'web_fetch',
            description: 'Abre un enlace concreto y devuelve su contenido en texto. Úsala solo cuando necesites leer una página que ya apareció en una búsqueda o que el usuario compartió. Máximo una página por mensaje.',
            parameters: {
              type: 'object',
              properties: {
                url: { type: 'string', description: 'URL HTTP o HTTPS que quieres leer' },
              },
              required: ['url'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'get_current_time',
            description: 'Obtiene la fecha y hora actual en Tijuana, Baja California (UTC-8 / UTC-7 en horario de verano).',
            parameters: { type: 'object', properties: {} },
          },
        },
        {
          type: 'function',
          function: {
            name: 'take_screenshot',
            description: 'Analiza la pantalla del stream para responder una pregunta visual concreta, por ejemplo sobre el juego, un video, un meme, la página abierta, el modelo VTuber o un error. Úsala cuando la persona pida mirar o el contexto visual sea necesario; no la uses por curiosidad ni para preguntas generales. Devuelve solo observaciones relevantes y visibles. Usa web_search aparte únicamente si hace falta verificar o identificar algo actual.',
            parameters: {
              type: 'object',
              properties: {
                focus: { type: 'string', description: 'Qué quieres ver o verificar en la pantalla. Opcional.' },
              },
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'get_running_apps',
            description: 'Lista las aplicaciones con ventana abierta en el PC del streamer (nombre del proceso y título de ventana). Úsala para saber qué juego o aplicación está usando, cuándo el chat pregunte qué está jugando, o cuando necesites identificar algo que corre en el PC sin tomar screenshot.',
            parameters: { type: 'object', properties: {} },
          },
        },
      ];

      if (memory) {
        tools.push({
          type: 'function',
          function: {
            name: 'search_memory',
            description: 'Busca RECUERDOS a largo plazo de conversaciones, datos personales de viewers (gustos, datos que han contado) y resúmenes de streams pasados. Úsala cuando el chat mencione a alguien que conozcas o te pregunte "te acuerdas", o cuando necesites contexto de otra conversación. No la uses por cada mensaje.',
            parameters: {
              type: 'object',
              properties: {
                query: { type: 'string', description: 'Qué quieres recordar, en lenguaje natural' },
                only_username: { type: 'string', description: 'Opcional. Si estás recordando sobre un viewer concreto, su nombre de Kick' },
                since_days: { type: 'integer', description: 'Opcional. Solo recuerdos de los últimos N días' },
              },
              required: ['query'],
            },
          },
        });
        tools.push({
          type: 'function',
          function: {
            name: 'remember_memory',
            description: 'Guarda un DATO PERSONAL a largo plazo que un viewer haya dicho sobre sí mismo, sobre otra persona o algo que debas recordar para siempre (gustos, aniversarios, juegos favoritos, anécdotas). Úsala cuando un viewer comparta algo personal y memorable. No guardes mensajes triviales o preguntas normales.',
            parameters: {
              type: 'object',
              properties: {
                subject: { type: 'string', description: 'La persona o cosa de quien se habla (ej: "marco")' },
                predicate: { type: 'string', description: 'La relación, en tercera persona (ej: "le gusta", "juega a", "vive en", "odia")' },
                object: { type: 'string', description: 'Qué es lo que le gusta/juega/etc (ej: "el anime")' },
                confidence: { type: 'number', description: 'Qué seguridad tienes (0.5 dudoso, 1.0 seguro). Opcional, por defecto 0.8' },
              },
              required: ['subject', 'predicate', 'object'],
            },
          },
        });
        if (typeof memory.searchLore === 'function') {
          tools.push({
            type: 'function',
            function: {
              name: 'search_lore',
              description: 'Busca en el libro de lore del stream: chistes internos, apodos, callbacks y bromas recurrentes. Úsala solo cuando la conversación haga referencia a algo del stream y necesites confirmar el contexto.',
              parameters: {
                type: 'object',
                properties: {
                  query: { type: 'string', description: 'Qué chiste, apodo o momento quieres recordar' },
                },
                required: ['query'],
              },
            },
          });
        }
        if (typeof memory.addLore === 'function') {
          tools.push({
            type: 'function',
            function: {
              name: 'remember_lore',
              description: 'Propone guardar un chiste interno, apodo o callback del stream. No guarda datos personales de viewers. Si quien escribe no es streamer o mod, queda pendiente de revisión. Máximo una propuesta por mensaje.',
              parameters: {
                type: 'object',
                properties: {
                  key: { type: 'string', description: 'Nombre corto del chiste, apodo o momento' },
                  value: { type: 'string', description: 'Explicación breve de qué significa y cuándo usarlo' },
                  category: { type: 'string', description: 'Opcional: chiste, apodo, callback, evento, otro' },
                },
                required: ['key', 'value'],
              },
            },
          });
        }
      }

      if (typeof getStreamStats === 'function') {
        tools.push({
          type: 'function',
          function: {
            name: 'get_stream_stats',
            description: 'Lee estadísticas reales del stream: tiempo encendido, plataformas en vivo, mensajes y usuarios del chat, y canción actual. Es solo lectura. Úsala cuando pregunten cómo va el stream, cuántos mensajes hay, quién chatea más o cuánto llevamos en vivo. No inventes cifras.',
            parameters: { type: 'object', properties: {} },
          },
        });
      }

      if (typeof getCurrentSong === 'function') {
        tools.push({
          type: 'function',
          function: {
            name: 'get_current_song',
            description: 'Consulta qué canción se está reproduciendo ahora y si está en pausa. Es solo lectura. Úsala cuando pregunten qué canción suena o quién canta. No inventes el título.',
            parameters: { type: 'object', properties: {} },
          },
        });
      }

      if (actions) {
        if (actions.canRoleAct(ctx.role, 'play_song')) {
          tools.push({
            type: 'function',
            function: {
              name: 'play_song',
              description: 'Prepara poner una canción en la cola de música. NO la reproduce de inmediato: deja la acción pendiente y la persona debe confirmar con "sí". Úsala solo si piden poner música o una canción concreta y esa persona tiene permiso.',
              parameters: {
                type: 'object',
                properties: {
                  query: { type: 'string', description: 'Nombre de la canción, artista o enlace de YouTube' },
                },
                required: ['query'],
              },
            },
          });
        }
        if (actions.canRoleAct(ctx.role, 'skip_song')) {
          tools.push({
            type: 'function',
            function: {
              name: 'skip_song',
              description: 'Prepara saltar la canción actual. NO la salta de inmediato: deja la acción pendiente y la persona debe confirmar con "sí". Úsala solo si lo piden y esa persona tiene permiso.',
              parameters: { type: 'object', properties: {} },
            },
          });
        }
      }

      async function call(msg, withTools) {
        const p = {
          model: MODEL,
          messages: msg,
          temperature,
          max_tokens: maxTokens,
          stream: false,
          extra_body: { thinking: { type: 'disabled' } },
        };
        if (userId) p.extra_body.user_id = userId;
        if (withTools) p.tools = tools;
        return client.chat.completions.create(p);
      }

      const lastUser = [...messages].reverse().find(m => m.role === 'user');
      const question = typeof lastUser?.content === 'string' ? lastUser.content : '';
      const ctx = {
        username: userName,
        question,
        language,
        role,
        canWriteLore,
        searchCount: 0,
        fetchCount: 0,
        loreWrites: 0,
      };
      const sumUsage = (a, b) => ({
        prompt: (a?.prompt || 0) + (b?.prompt || 0),
        completion: (a?.completion || 0) + (b?.completion || 0),
        total: (a?.total || 0) + (b?.total || 0),
        cacheHit: (a?.cacheHit || 0) + (b?.cacheHit || 0),
      });
      const textOf = (choice) => {
        const c = choice?.message?.content;
        if (typeof c === 'string') return c;
        if (Array.isArray(c)) return c.map(p => (typeof p === 'string' ? p : (p?.text || ''))).join('');
        return '';
      };
      const isToolCall = (choice) => choice?.finish_reason === 'tool_calls' && Array.isArray(choice?.message?.tool_calls) && choice.message.tool_calls.length > 0;

      const response = await call(messages, !noTools);

      if (!response.choices?.length) {
        throw new Error('DeepSeek API: respuesta vacía');
      }

      let choice = response.choices[0];
      let usage = toUsage(response.usage);
      let usedTools = false;
      const toolNames = [];

      if (isToolCall(choice)) {
        const allMessages = [...messages];
        usedTools = true;

        for (let round = 0; round < 2; round++) {
          allMessages.push(choice.message);
          const toolResults = [];
          for (const tc of choice.message.tool_calls) {
            if (tc?.function?.name) toolNames.push(tc.function.name);
            toolResults.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: await executeToolCall(tc, ctx),
            });
          }
          allMessages.push(...toolResults);

          const followUp = await call(allMessages, !noTools);
          if (!followUp.choices?.length) {
            throw new Error('DeepSeek API: respuesta vacía tras tool call');
          }
          usage = sumUsage(usage, toUsage(followUp.usage));
          choice = followUp.choices[0];

          if (!isToolCall(choice)) break;
        }

        // Si el modelo sigue pidiendo tools tras el límite, damos los resultados pendientes y forzamos respuesta final sin tools.
        if (isToolCall(choice)) {
          console.warn('[VTUBER-AI] Límite de rondas de tools alcanzado; forzando respuesta final sin tools');
          allMessages.push(choice.message);
          for (const tc of choice.message.tool_calls) {
            if (tc?.function?.name) toolNames.push(tc.function.name);
            allMessages.push({
              role: 'tool',
              tool_call_id: tc.id,
              content: await executeToolCall(tc, ctx),
            });
          }
          const finalResponse = await call(allMessages, false);
          if (!finalResponse.choices?.length) {
            throw new Error('DeepSeek API: respuesta vacía tras tool calls');
          }
          usage = sumUsage(usage, toUsage(finalResponse.usage));
          choice = finalResponse.choices[0];
        }

        let text = textOf(choice);
        if (!text.trim()) {
          console.warn('[VTUBER-AI] Respuesta vacía tras tools (' + toolNames.join(',') + '); intentando síntesis de rescate');
          const rescue = await call([
            ...allMessages,
            { role: 'system', content: 'Responde ahora en una sola frase breve, en personaje, usando solo lo que ya confirmaste con las herramientas. Si no pudiste confirmarlo, dilo con naturalidad. No menciones herramientas ni busques más.' },
          ], false);
          if (rescue.choices?.length) {
            usage = sumUsage(usage, toUsage(rescue.usage));
            text = textOf(rescue.choices[0]);
          }
        }

        if (!text.trim()) {
          console.warn('[VTUBER-AI] Sin texto final tras tools (' + toolNames.join(',') + '), finish_reason=' + (choice?.finish_reason || 'unknown'));
        }
        return { text, usage, usedTools: true, toolNames };
      }

      return { text: textOf(choice), usage, usedTools: false, toolNames: [] };
    },
  };
}

module.exports = { createDeepSeekClient };
