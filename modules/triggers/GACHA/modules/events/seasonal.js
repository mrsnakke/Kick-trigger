// ponytail: eventos de temporada del gacha (recompensa única por usuario y ventana de tiempo).
// La config vive en GachaWish/seasonal_events.json y se edita desde el dashboard.
const DEFAULT_MESSAGES = {
  claimed: '{emoji} @{user} recibió {keys} 🔑 en el evento {name}. ¡Que la suerte te acompañe!',
  already: '{emoji} @{user} ya reclamaste este evento. No se puede dos veces.',
  notStarted: '{emoji} El evento {name} todavía no empezó.',
  ended: '{emoji} El evento {name} ya terminó.',
  disabled: '⛔ El evento {name} está desactivado.',
}

const STATUS_LABELS = {
  active: 'Activo',
  scheduled: 'Programado',
  ended: 'Finalizado',
  disabled: 'Desactivado',
  invalid: 'Inválido',
}

function normalizeCommand(value) {
  return String(value || '').trim().replace(/^!+/, '').toLowerCase()
}

function toAliasArray(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') return value.split(',')
  return []
}

function getStartAt(ev) {
  return new Date(ev?.startAt)
}

function getEndAt(ev) {
  const start = getStartAt(ev)
  if (isNaN(start.getTime())) return new Date(NaN)
  return new Date(start.getTime() + Number(ev.hours) * 3600000)
}

function getStatus(ev, now = Date.now()) {
  if (!ev) return 'invalid'
  if (ev.enabled === false) return 'disabled'
  const start = getStartAt(ev)
  if (isNaN(start.getTime())) return 'invalid'
  const end = getEndAt(ev)
  if (now < start.getTime()) return 'scheduled'
  if (now >= end.getTime()) return 'ended'
  return 'active'
}

// Devuelve el evento que corresponde al comando. Si hay varios (no debería,
// la validación lo impide), prioriza el que está activo.
function findEvent(events, command) {
  const cmd = normalizeCommand(command)
  if (!cmd) return null
  const matches = (events || []).filter((ev) => {
    if (normalizeCommand(ev.command) === cmd) return true
    return toAliasArray(ev.aliases).some((a) => normalizeCommand(a) === cmd)
  })
  if (matches.length === 0) return null
  return matches.find((ev) => getStatus(ev) === 'active') || matches[0]
}

function renderMessage(template, vars) {
  const tpl = String(template || '')
  return tpl.replace(/\{(\w+)\}/g, (_, key) => {
    const value = vars?.[key]
    return value === undefined || value === null ? `{${key}}` : String(value)
  })
}

function normalizeEvent(raw) {
  const ev = raw || {}
  const command = normalizeCommand(ev.command)
  const messages = { ...DEFAULT_MESSAGES, ...(ev.messages || {}) }
  for (const key of Object.keys(DEFAULT_MESSAGES)) {
    if (typeof messages[key] !== 'string' || !messages[key].trim()) {
      messages[key] = DEFAULT_MESSAGES[key]
    }
  }
  return {
    id: String(ev.id || '').trim(),
    enabled: ev.enabled !== false,
    command,
    aliases: [...new Set(toAliasArray(ev.aliases).map(normalizeCommand).filter(Boolean))],
    name: String(ev.name || command || 'Evento').trim().slice(0, 60),
    emoji: String(ev.emoji || '🎁').trim().slice(0, 8),
    keys: parseInt(ev.keys, 10),
    startAt: String(ev.startAt || '').trim(),
    hours: Number(ev.hours),
    messages,
  }
}

// Devuelve un string de error o null si todo está bien.
function validateEvents(events) {
  if (!Array.isArray(events)) return 'La lista de eventos debe ser un array.'
  const ids = new Set()
  const commands = new Set()

  for (const raw of events) {
    if (!raw || typeof raw !== 'object') return 'Hay un evento inválido.'
    const ev = normalizeEvent(raw)

    if (!/^[a-z0-9_-]{2,60}$/i.test(ev.id)) {
      return `ID inválido: "${ev.id}". Usá letras, números, guion o guion bajo.`
    }
    if (ids.has(ev.id)) return `ID duplicado: "${ev.id}".`
    ids.add(ev.id)

    if (!/^[a-z0-9_-]{2,32}$/.test(ev.command)) {
      return `Comando inválido en "${ev.id}": "${ev.command}".`
    }
    if (commands.has(ev.command)) return `Comando duplicado: !${ev.command}.`
    commands.add(ev.command)

    for (const alias of ev.aliases) {
      if (!/^[a-z0-9_-]{2,32}$/.test(alias)) {
        return `Alias inválido en "${ev.id}": "${alias}".`
      }
      if (commands.has(alias)) return `Comando/alias duplicado: !${alias}.`
      commands.add(alias)
    }

    if (!Number.isInteger(ev.keys) || ev.keys < 1 || ev.keys > 100000) {
      return `Cantidad de llaves inválida en "${ev.id}".`
    }
    if (!Number.isFinite(ev.hours) || ev.hours <= 0 || ev.hours > 24 * 365) {
      return `Horas de validez inválidas en "${ev.id}".`
    }
    if (isNaN(getStartAt(ev).getTime())) {
      return `Fecha de inicio inválida en "${ev.id}".`
    }
  }

  return null
}

module.exports = {
  DEFAULT_MESSAGES,
  STATUS_LABELS,
  normalizeCommand,
  getStartAt,
  getEndAt,
  getStatus,
  findEvent,
  renderMessage,
  normalizeEvent,
  validateEvents,
}
