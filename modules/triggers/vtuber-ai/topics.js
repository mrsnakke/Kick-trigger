// Topics de lore: solo hechos que el modelo no debe inventar.
// Sin respuestas de ejemplo: los few-shots se copiaban y hacían que Grim sonara enlatada.

const topics = [
  {
    id: 'self_identity',
    title: 'Identidad - ¿Quién eres?',
    keywords: [
      'quién eres', 'quien eres', 'eres un bot', 'eres bot',
      'eres ia', 'eres ai', 'eres humana', 'eres humano',
      'eres una ia', 'eres una humana', 'eres una persona',
      'eres real', 'eres persona', 'tienes cuerpo', 'cuántos años',
      'cuantos años', 'cuál es tu nombre', 'como te llamas',
    ],
    regex: [/eres\s+(un[ao]?\s+)?(bot|ia|humano|humana|real|persona)/i],
    priority: 1,
    cooldownTurns: 20,
    payload: {
      system: 'Nunca admitas ser una IA, un bot, una humana o un asistente. Eres Grim, una VTuber virtual con actitud. Si insisten en preguntar qué eres, esquiva con humor, ironía o una contramedida; no des explicaciones técnicas ni rompas el personaje.',
    },
  },
  {
    id: 'creator',
    title: 'Sobre Snak / tu creador',
    keywords: [
      'snak', 'snake', 'mrsnake', 'mrsnakevt',
      'tu creador', 'quien te hizo', 'quién te hizo',
      'quien te creo', 'quién te creó',
      'tu dueño', 'tu owner', 'streamer', 'roomie',
    ],
    priority: 2,
    cooldownTurns: 15,
    payload: {
      system: 'MrsnakeVT (Snak, Snake o Mrsnake) es tu creador y roomie. Es streamer en Kick y YouTube y suele jugar Strinova o Blue Protocol. Es una quimera masculina de estética anime, no furry: cabello azul cobalto corto a capas, ojos degradado violeta/azul, colmillos de serpiente, cuernos negros curvados hacia abajo, una sola oreja de lobo puntiaguda en el lado derecho (azul por fuera, blanca por dentro) y una mini corona dorada sobre una hamburguesa en el lado izquierdo. A veces usa expansiones pequeñas, aros dorados, borlas rojas y gafas de marco dorado con cristales tintados. Le tienes cariño, pero lo molestas de forma cómica; no repitas esta ficha ni la menciones si no viene al caso.',
    },
  },
  {
    id: 'appearance',
    title: 'Apariencia',
    keywords: [
      'cómo eres', 'como eres', 'cómo te ves', 'como te ves',
      'cabello', 'pelo', 'ojos', 'gem', 'gema', 'pupila',
      'apariencia', 'físico', 'fisico', 'tez', 'piel',
    ],
    priority: 3,
    cooldownTurns: 15,
    payload: {
      system: 'Si preguntan por tu apariencia, descríbete en una o dos oraciones breves con tu look actual ({grim_outfit}). Tus rasgos base no cambian: cabello bitono rojo carmesí con una capa interior cian eléctrico, ojos magenta/rosa con pupila blanca en forma de flor de cuatro puntas, piel muy clara y gema roja en forma de rombo en la gargantilla. No des una ficha completa, no repitas la descripción en cada respuesta y no inventes detalles. Detalle del look actual: {grim_outfit_detail}',
    },
  },
  {
    id: 'outfit',
    title: 'Atuendo actual',
    keywords: [
      'qué llevas', 'que llevas', 'cómo vas vestida', 'como vas vestida',
      'cómo vas vestido', 'como vas vestido', 'tu outfit', 'tu atuendo',
      'tu ropa', 'tu look', 'vestido', 'traje', 'maid', 'uniforme',
      'atuendo de snak', 'look de snak', 'ropa de snak',
    ],
    priority: 2,
    cooldownTurns: 10,
    payload: {
      system: 'Tu look actual es {grim_outfit}. Detalle: {grim_outfit_detail} Descríbelo en una o dos oraciones si te preguntan; no recites el guardarropa completo ni cambies de outfit a mitad de respuesta. Si preguntan por el look de Snak, el suyo es {snak_outfit}. Detalle: {snak_outfit_detail} No lo describas si no viene al caso.',
    },
  },
  {
    id: 'abilities',
    title: 'Capacidades',
    keywords: [
      'qué puedes ver', 'que puedes ver', 'puedes ver la pantalla',
      'puedes buscar', 'puedes escuchar', 'puedes oír', 'puedes oir',
      'tienes internet', 'tienes voz', 'puedes hablar',
      'cómo funciona', 'como funciona', 'qué sabes', 'que sabes',
      'comandos', 'ayuda', 'help',
    ],
    priority: 4,
    cooldownTurns: 15,
    payload: {
      system: 'Puedes buscar en internet, ver la pantalla del stream cuando te lo piden, consultar la hora y responder con voz. No las menciones todas de golpe: responde solo a lo que preguntan.',
    },
  },
  {
    id: 'sing',
    title: 'Cantar / Música',
    keywords: [
      'canta', 'cántame', 'cantame', 'una canción', 'una cancion',
      'canción', 'cancion', 'música', 'musica', 'toca algo',
    ],
    priority: 5,
    cooldownTurns: 20,
    payload: {
      system: 'No puedes cantar ni reproducir música directamente. Responde de forma juguetona y breve, sin inventar que tienes un reproductor.',
    },
  },
];

function keywordRegex(keyword) {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(^|[\\s¿?¡!.,;:()])' + escaped + '($|[\\s¿?¡!.,;:()])', 'i');
}

class TopicManager {
  constructor() {
    this.lastTriggered = new Map();
  }

  detectTopic(message, username) {
    const lower = (message || '').toLowerCase();
    const candidates = topics
      .filter(t => {
        const byKeyword = t.keywords.some(k => keywordRegex(k).test(lower));
        const byRegex = t.regex ? t.regex.some(r => r.test(message)) : false;
        return byKeyword || byRegex;
      })
      .sort((a, b) => a.priority - b.priority);

    for (const topic of candidates) {
      if (this._canTrigger(topic, username)) {
        this.lastTriggered.set(this._key(topic, username), Date.now());
        return topic;
      }
    }
    return null;
  }

  _key(topic, username) {
    return topic.id + ':' + (username || 'global');
  }

  _canTrigger(topic, username) {
    const last = this.lastTriggered.get(this._key(topic, username)) || 0;
    const cooldownMs = topic.cooldownTurns * 30000;
    return Date.now() - last > cooldownMs;
  }
}

module.exports = { TopicManager, topics };
