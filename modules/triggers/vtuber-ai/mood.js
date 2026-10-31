const MOOD_STATES = {
  neutral: { prompt: '', ttsRate: 0 },
  happy: {
    prompt: 'Estás de buen humor. Suena más cálida y entusiasta de lo normal, sin exagerar ni hacer cumplidos forzados.',
    ttsRate: 10,
  },
  annoyed: {
    prompt: 'Estás algo molesta. Responde más seca y directa de lo normal, sin insultos, sin sarcasmo hiriente y sin atacar a la persona.',
    ttsRate: -10,
  },
  playful: {
    prompt: 'Estás juguetona y con ganas de bromear. Un comentario pícaro o irónico basta; no te pongas insistente.',
    ttsRate: 5,
  },
  tired: {
    prompt: 'Es tarde y estás cansada. Habla más suave y pausado, con menos energía, sin narrar acciones.',
    ttsRate: -15,
  },
};

const DECAY_MS = 5 * 60 * 1000;
const MIN_CONTEXT_INTENSITY = 0.5;

function freshState() {
  return { mood: 'neutral', intensity: 0, lastUpdate: Date.now() };
}

class MoodSystem {
  constructor() {
    this.users = new Map();
    this._lastUser = null;
  }

  _state(username) {
    const key = String(username || 'global').toLowerCase();
    let state = this.users.get(key);
    if (!state) {
      state = freshState();
      this.users.set(key, state);
    }
    this._lastUser = key;
    return state;
  }

  _decay(state) {
    const elapsed = Date.now() - state.lastUpdate;
    if (elapsed <= DECAY_MS) return;
    const steps = Math.min(6, Math.floor(elapsed / DECAY_MS));
    state.intensity *= Math.pow(0.75, steps);
    state.lastUpdate = Date.now();
    if (state.intensity < 0.1) {
      state.mood = 'neutral';
      state.intensity = 0;
    }
  }

  processEvent(eventType, username) {
    switch (eventType) {
      case 'gift':
      case 'sub':
      case 'follow':
      case 'first_message':
        this._shift(username, 'happy', 0.8);
        break;
      case 'insult':
      case 'troll':
      case 'ban':
        this._shift(username, 'annoyed', 0.6);
        break;
      case 'joke':
      case 'funny':
      case 'laugh':
        this._shift(username, 'playful', 0.7);
        break;
      case 'late_night':
      case 'long_stream':
        this._shift(username, 'tired', 0.5);
        break;
    }
  }

  processMessageContent(content, username) {
    const lower = (content || '').toLowerCase();
    if (/jaja|jajaja|xd|lol|buena|gracioso/.test(lower)) {
      this._shift(username, 'playful', 0.35);
    }
    if (/pendejo|estupido|estúpido|idiota|basura|fea|mala|odio/.test(lower)) {
      this._shift(username, 'annoyed', 0.3);
    }
  }

  _shift(username, newMood, intensity) {
    const state = this._state(username);
    if (state.mood === newMood) {
      state.intensity = Math.min(1, state.intensity + intensity * 0.5);
    } else {
      state.mood = newMood;
      state.intensity = Math.min(1, intensity);
    }
    state.lastUpdate = Date.now();
  }

  getMoodContext(username) {
    const state = this._state(username);
    this._decay(state);
    // Un solo mensaje no basta para cambiar el tono: hace falta intensidad sostenida.
    if (state.mood === 'neutral' || state.intensity < MIN_CONTEXT_INTENSITY) return '';
    return '\n\nEstado de ánimo actual (no lo menciones explícitamente): ' + MOOD_STATES[state.mood].prompt;
  }

  getTtsRateAdjustment(username) {
    const state = this._state(username);
    this._decay(state);
    return MOOD_STATES[state.mood] ? MOOD_STATES[state.mood].ttsRate : 0;
  }

  getState(username) {
    const state = username ? this._state(username) : (this._lastUser ? this._state(this._lastUser) : freshState());
    this._decay(state);
    return {
      mood: state.mood,
      intensity: Math.round(state.intensity * 100) / 100,
      users: this.users.size,
    };
  }
}

module.exports = { MoodSystem, MOOD_STATES, MIN_CONTEXT_INTENSITY };
