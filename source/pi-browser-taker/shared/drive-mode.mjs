export function normalizeMode(value) {
  return value === 'FSD' ? 'FSD' : ['AP', 'on', 'assigned'].includes(value) ? 'AP' : 'OFF';
}
export function isHiddenPickTitle(title = '') {
  return /(?:#[a-f\d]{8}$|\bfork\b|\bcouncil\b|child session|internal helper)/i.test(title);
}
export function isSessionId(value) {
  return typeof value === 'string' && (/^ses_[\w-]+$/.test(value) || /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value));
}
