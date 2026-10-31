// Acciones del stream con permisos, confirmación y auditoría.
//
// La IA no controla OBS. Solo puede preparar acciones de música y, si el rol
// alcanza, ejecutarlas después de que la misma persona las confirme.
const ROLE_LEVEL = { viewer: 0, vip: 1, mod: 2, streamer: 3, owner: 3 };

const DEFAULT_PERMISSIONS = {
  play_song: 'mod',
  skip_song: 'mod',
};

const ACTION_DEFS = {
  play_song: {
    label: 'poner una canción',
    describe: (params) => 'poner "' + params.query + '" en la cola de música',
  },
  skip_song: {
    label: 'saltar la canción',
    describe: () => 'saltar la canción actual',
  },
};

const PENDING_TTL_MS = 90 * 1000;

let permissions = { ...DEFAULT_PERMISSIONS };
let auditLogger = null;
const pending = new Map();

function setPermissions(next) {
  permissions = { ...DEFAULT_PERMISSIONS, ...(next || {}) };
}

function getPermissions() {
  return { ...permissions };
}

function setAuditLogger(fn) {
  auditLogger = typeof fn === 'function' ? fn : null;
}

function normalizeUser(username) {
  return String(username || 'anon').toLowerCase();
}

function normalizeRole(role) {
  const value = String(role || 'viewer').toLowerCase();
  return ROLE_LEVEL[value] != null ? value : 'viewer';
}

function roleLevel(role) {
  return ROLE_LEVEL[normalizeRole(role)];
}

function canRoleAct(role, action) {
  const def = ACTION_DEFS[action];
  if (!def) return false;
  const required = permissions[action] || 'mod';
  return roleLevel(role) >= roleLevel(required);
}

function canRoleActAny(role) {
  return Object.keys(ACTION_DEFS).some((action) => canRoleAct(role, action));
}

function getMusic() {
  try {
    return require('../Music/client');
  } catch {
    return null;
  }
}

function audit(entry) {
  const payload = {
    username: normalizeUser(entry.username),
    action: entry.action,
    params: entry.params || {},
    status: entry.status,
    detail: entry.detail || '',
  };
  try {
    if (auditLogger) auditLogger(payload);
  } catch {}
  const suffix = payload.detail ? ' · ' + payload.detail : '';
  console.log('[VTUBER-AI] Acción ' + payload.action + ' [' + payload.status + '] por ' + payload.username + suffix);
}

async function prepare({ username, role, action, params }) {
  const def = ACTION_DEFS[action];
  if (!def) return { ok: false, error: 'Acción desconocida.' };

  const normalizedRole = normalizeRole(role);
  if (!canRoleAct(normalizedRole, action)) {
    audit({ username, action, params, status: 'denied' });
    return { ok: false, permission: true, error: 'No tienes permiso para ' + def.label + '.' };
  }

  const p = { ...(params || {}) };
  try {
    if (action === 'play_song') {
      p.query = String(p.query || p.song || '').trim();
      if (!p.query) throw new Error('Falta el nombre o enlace de la canción');
      if (p.query.length > 180) p.query = p.query.slice(0, 180);
    } else if (action === 'skip_song') {
      if (!getMusic()) throw new Error('El reproductor de música no está disponible');
    }
  } catch (err) {
    audit({ username, action, params: p, status: 'error', detail: err.message });
    return { ok: false, error: err.message };
  }

  const key = normalizeUser(username);
  pending.set(key, {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    username,
    role: normalizedRole,
    action,
    params: p,
    createdAt: Date.now(),
  });

  audit({ username, action, params: p, status: 'pending' });
  return {
    ok: true,
    pending: true,
    action,
    params: p,
    description: def.describe(p),
  };
}

async function executePending(entry) {
  const { action, params } = entry;

  try {
    if (action === 'play_song') {
      const music = getMusic();
      if (!music) throw new Error('El reproductor de música no está disponible');
      let videoId = music.videoIdFromUrl(params.query);
      if (!videoId) {
        const searchResult = await music.search(params.query);
        videoId = music.extractVideoIdFromSearch(searchResult);
      }
      if (!videoId) throw new Error('No encontré esa canción en YouTube');
      await music.addToQueue(videoId);
      return { ok: true, action, detail: params.query };
    }

    if (action === 'skip_song') {
      const music = getMusic();
      if (!music) throw new Error('El reproductor de música no está disponible');
      await music.next();
      return { ok: true, action };
    }

    throw new Error('Acción desconocida');
  } catch (err) {
    return { ok: false, action, error: err.message };
  }
}

async function confirm({ username, role }) {
  const key = normalizeUser(username);
  const entry = pending.get(key);

  if (!entry) return { ok: false, error: 'No hay ninguna acción pendiente.' };
  if (Date.now() - entry.createdAt > PENDING_TTL_MS) {
    pending.delete(key);
    audit({ username, action: entry.action, params: entry.params, status: 'expired' });
    return { ok: false, error: 'La confirmación expiró. Vuelve a pedir la acción.' };
  }

  pending.delete(key);

  if (!canRoleAct(normalizeRole(role), entry.action)) {
    audit({ username, action: entry.action, params: entry.params, status: 'denied' });
    return { ok: false, error: 'No tienes permiso para esa acción.' };
  }

  const result = await executePending(entry);
  audit({
    username,
    action: entry.action,
    params: entry.params,
    status: result.ok ? 'done' : 'error',
    detail: result.error || result.detail || '',
  });
  return result;
}

function getPending(username) {
  const key = normalizeUser(username);
  const entry = pending.get(key);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > PENDING_TTL_MS) {
    pending.delete(key);
    audit({ username, action: entry.action, params: entry.params, status: 'expired' });
    return null;
  }
  return { ...entry };
}

function cancel(username) {
  return pending.delete(normalizeUser(username));
}

module.exports = {
  DEFAULT_PERMISSIONS,
  ACTION_DEFS,
  ROLE_LEVEL,
  setPermissions,
  getPermissions,
  setAuditLogger,
  normalizeRole,
  roleLevel,
  canRoleAct,
  canRoleActAny,
  prepare,
  confirm,
  getPending,
  cancel,
};
