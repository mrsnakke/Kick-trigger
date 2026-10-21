const OpenAI = require('openai');
const vision = require('../iA Vision/server');

const VISION_PROMPT = 'Actúas como los ojos de Grim, una VTuber tsundere transmitiendo en vivo en Kick. Describe en español, en presente y con estilo de narración en vivo TODO lo relevante que ves en la pantalla, sea lo que sea que esté mostrando: un juego si hay gameplay, un video, un meme (lee su texto tal cual si se ve), una página web, el modelo VTuber, textos del chat, overlays, menús, errores o momentos graciosos. Sé específico y factual: NO inventes nada que no esté realmente en la pantalla. Si el contenido es un meme o video, describe lo que se ve con detalle para poder identificarlo después.'

// deepseek-flash es el alias vigente de DeepSeek-V4.1-Flash-1017 (2026-10-17).
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-flash';

// DeepSeek Search & Fetch API (2026-10-17). Usa la misma API key del modelo.
const DEEPSEEK_SEARCH_URL = 'https://api.deepseek.com/v1/tools/search';
const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';
const MAX_SEARCHES_PER_MESSAGE = 1;

function short(text, max) {
  const value = String(text || '').replace(/\s+/g, ' ').trim();
  return value.length > max ? value.slice(0, max).trimEnd() + '…' : value;
}

async function searchWithDeepSeek(apiKey, query, question) {
  const body = { query: short(query, 128), count: 5, need_content: false };
  if (question) body.ori_question = short(question, 128);
  const res = await fetch(DEEPSEEK_SEARCH_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const details = short(await res.text(), 300);
    throw new Error('DeepSeek Search HTTP ' + res.status + (details ? ': ' + details : ''));
  }
  const data = await res.json();
  const results = Array.isArray(data.results) ? data.results : [];
  if (!results.length) return null;
  return results.slice(0, 5).map((r, index) => {
    const summary = r.summary || r.snippet || '';
    const date = r.date ? ' Fecha: ' + r.date.slice(0, 10) + '.' : '';
    return (index + 1) + '. ' + (r.title || 'Sin título') + '\n' + (r.url || '') + '\n' + short(summary, 900) + date;
  }).join('\n\n');
}

async function searchWithTavily(searchApiKey, query) {
  const res = await fetch(TAVILY_SEARCH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: searchApiKey,
      query,
      search_depth: 'basic',
      include_answer: true,
      max_results: 5,
    }),
  });
  if (!res.ok) throw new Error('Tavily HTTP ' + res.status);
  const data = await res.json();
  if (data.answer) return data.answer;
  if (data.results?.length) {
    return data.results.map((r, index) =>
      (index + 1) + '. ' + (r.title || 'Sin título') + '\n' + (r.url || '') + '\n' + short(r.content, 900)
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

  async function executeToolCall(toolCall, ctx) {
    if (toolCall.function.name === 'web_search') {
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
        const result = await searchWithDeepSeek(apiKey, query, ctx.question);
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
    if (toolCall.function.name === 'get_current_time') {
      const now = new Date();
      const tijuana = new Intl.DateTimeFormat('es-MX', {
        timeZone: 'America/Tijuana',
        dateStyle: 'full',
        timeStyle: 'long',
        hour12: false,
      }).format(now);
      return tijuana;
    }
    if (toolCall.function.name === 'take_screenshot') {
      try {
        const { focus = '' } = JSON.parse(toolCall.function.arguments || '{}');
        const prompt = VISION_PROMPT + (focus ? ` Contexto de lo que se pregunta o quiere verificar: ${focus}` : '');
        const description = await vision.analyze(apiKey, prompt);
        return `ESTO ES LO QUE VES AHORA EN PANTALLA:\n${description}`;
      } catch (e) {
        return `No pude capturar o analizar la pantalla: ${e.message}`;
      }
    }
    if (toolCall.function.name === 'get_running_apps') {
      try {
        const apps = await vision.getRunningApps();
        if (!apps.length) return 'No hay aplicaciones con ventana abierta detectadas.';
        return 'APLICACIONES ABIERTAS EN EL PC:\n' + apps.map(a => `- ${a.name}: "${a.title}"`).join('\n');
      } catch (e) {
        return `No pude obtener la lista de aplicaciones: ${e.message}`;
      }
    }
    if (toolCall.function.name === 'search_memory' && memory) {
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
    if (toolCall.function.name === 'remember_memory' && memory) {
      try {
        const { subject, predicate, object, confidence } = JSON.parse(toolCall.function.arguments);
        memory.rememberMemory({ subject, predicate, object, confidence, sourceUser: ctx.username });
        return 'Guardado en memoria a largo plazo.';
      } catch (e) {
        return 'Error guardando en memoria: ' + e.message;
      }
    }
    return `Función '${toolCall.function.name}' no disponible.`;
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
    async complete({ messages, temperature = 1.3, maxTokens = 512, userId, userName = null, noTools = false }) {
      const tools = [
        {
          type: 'function',
          function: {
            name: 'web_search',
            description: 'Busca información actualizada en internet. Úsala SOLO cuando la respuesta dependa de datos recientes, verificables o que no están en tu conocimiento (noticias, precios, versiones, eventos). No la uses para charla casual, opiniones, albures, preguntas de cultura general que ya sabes, ni para “por si acaso”. Máximo una búsqueda por mensaje.',
            parameters: {
              type: 'object',
              properties: {
                query: {
                  type: 'string',
                  description: 'La consulta de búsqueda',
                },
              },
              required: ['query'],
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'get_current_time',
            description: 'Obtiene la fecha y hora actual en Tijuana, Baja California (UTC-8 / UTC-7 en horario de verano).',
            parameters: {
              type: 'object',
              properties: {},
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'take_screenshot',
            description: 'Toma un screenshot de la pantalla del stream y lo analiza, devolviéndote una descripción de lo que está pasando. Úsala cuando necesites saber qué hay en pantalla para responder mejor: si el chat menciona algo visual del stream (un juego, un video, un meme, una web), si te preguntan por el juego, el modelo VTuber, un error, o si simplemente sientes que necesitas ver la pantalla para dar una buena respuesta. Usa web_search después si el contenido que viste necesita ser identificado o verificado. No la uses en preguntas generales que no requieren contexto visual.',
            parameters: {
              type: 'object',
              properties: {
                focus: {
                  type: 'string',
                  description: 'Qué quieres ver o verificar en la pantalla. Opcional.',
                },
              },
            },
          },
        },
        {
          type: 'function',
          function: {
            name: 'get_running_apps',
            description: 'Lista las aplicaciones con ventana abierta en el PC del streamer (nombre del proceso y título de ventana). Úsala para saber qué juego o aplicación está usando, cuándo el chat pregunte qué está jugando, o cuando necesites identificar algo que corre en el PC sin tomar screenshot.',
            parameters: {
              type: 'object',
              properties: {},
            },
          },
        },
      ];

      if (memory) {
        tools.push({
          type: 'function',
          function: {
            name: 'search_memory',
            description: 'Busca RECUERDOS a largo plazo de conversaciones, datos personales de viewers (gustos, datos que han contado) y resúmenes de streams pasados. Úsala cuando el chat mencione a alguien que conozcas o te pregunte "te acuerdas", o cuando necesites contexto de otra conversación. No la abusen por cada mensaje.',
            parameters: {
              type: 'object',
              properties: {
                query: {
                  type: 'string',
                  description: 'Qué quieres recordar, en lenguaje natural',
                },
                only_username: {
                  type: 'string',
                  description: 'Opcional. Si estás recordando sobre un viewer concreto, su nombre de Kick',
                },
                since_days: {
                  type: 'integer',
                  description: 'Opcional. Solo recuerdos de los últimos N días',
                },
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
                subject: {
                  type: 'string',
                  description: 'La persona o cosa de quien se habla (ej: "marco")',
                },
                predicate: {
                  type: 'string',
                  description: 'La relación, en tercera persona (ej: "le gusta", "juega a", "vive en", "odia")',
                },
                object: {
                  type: 'string',
                  description: 'Qué es lo que le gusta/juega/etc (ej: "el anime")',
                },
                confidence: {
                  type: 'number',
                  description: 'Qué seguridad tienes (0.5 dudoso, 1.0 seguro). Opcional, por defecto 0.8',
                },
              },
              required: ['subject', 'predicate', 'object'],
            },
          },
        });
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
      const ctx = { username: userName, question, searchCount: 0 };
      const response = await call(messages, !noTools);

      if (!response.choices?.length) {
        throw new Error('DeepSeek API: respuesta vacía');
      }

      const choice = response.choices[0];
      const usage = toUsage(response.usage);

      if (choice.finish_reason === 'tool_calls' && choice.message?.tool_calls) {
        const allMessages = [...messages];
        let lastChoice = choice;
        let totalUsage = usage;

        for (let round = 0; round < 2; round++) {
          allMessages.push(lastChoice.message);
          const toolResults = [];
          for (const tc of lastChoice.message.tool_calls) {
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
          totalUsage = toUsage(followUp.usage);
          lastChoice = followUp.choices[0];

          if (lastChoice.finish_reason !== 'tool_calls' || !lastChoice.message?.tool_calls) {
            return {
              text: lastChoice.message.content,
              usage: {
                prompt: usage.prompt + totalUsage.prompt,
                completion: usage.completion + totalUsage.completion,
                total: usage.total + totalUsage.total,
                cacheHit: usage.cacheHit + totalUsage.cacheHit,
              },
            };
          }
        }

        const finalResponse = await call([...allMessages], false);
        if (!finalResponse.choices?.length) {
          throw new Error('DeepSeek API: respuesta vacía tras tool calls');
        }
        const finalUsage = toUsage(finalResponse.usage);
        return {
          text: finalResponse.choices[0].message.content,
          usage: {
            prompt: usage.prompt + finalUsage.prompt,
            completion: usage.completion + finalUsage.completion,
            total: usage.total + finalUsage.total,
            cacheHit: usage.cacheHit + finalUsage.cacheHit,
          },
        };
      }

      return { text: choice.message.content, usage };
    },
  };
}

module.exports = { createDeepSeekClient };