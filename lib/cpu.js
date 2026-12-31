// Accept bare YAML numbers and CNB display labels. Never interpolate the
// original label into YAML or a shell command.
export function parseCpus(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (/^500m$/i.test(text)) return 0.5
  const match = /^(\d+(?:\.\d+)?|\.5)(?:\s*(?:c|核)(?:\s*[/·]?\s*\d+(?:\.\d+)?\s*gb?)?)?$/i.exec(text)
  return match ? parseCpus(Number(match[1])) : null
}

export function runnerCpus(value, fallback) {
  const cpus = parseCpus(value)
  if (cpus === 0.5) return cpus
  if (cpus === null || cpus < 1) return fallback
  return Math.min(64, Math.round(cpus))
}
