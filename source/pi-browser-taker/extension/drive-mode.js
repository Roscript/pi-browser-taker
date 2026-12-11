export function normalizeMode(value) { return value === 'FSD' ? 'FSD' : ['AP', 'on', 'assigned'].includes(value) ? 'AP' : 'OFF'; }
// Host and network errors are operational English strings; show the next step
// instead of passing them through untranslated.
export function friendlyError(message = '') {
  const text = String(message);
  if (/discovery unavailable|failed to fetch|networkerror|load failed|fetch failed/i.test(text)) return '未连接到本地 Pi，请确认 Pi 已启动';
  if (/no live pi target|pi 未响应|unknown message/i.test(text)) return '没有可用的 Pi 会话';
  if (/pairing failed/i.test(text)) return 'Pi 会话配对失败，请重试';
  if (/pi request failed|pi 未确认排队/i.test(text)) return 'Pi 未接收本次请求';
  return text;
}
export function isHiddenPickTitle(title = '') { return /(?:#[a-f\d]{8}$|\bfork\b|\bcouncil\b|child session|internal helper)/i.test(title); }
export function allowedOrigin(url, patterns = '') {
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;
  return String(patterns).split(/[\s,]+/).filter(Boolean).some(pattern => {
    if (pattern === '*') return true;
    if (pattern.startsWith('*.')) { const suffix = pattern.slice(2).toLowerCase(); return parsed.hostname.endsWith('.' + suffix); }
    if (pattern.includes('://')) { try { return new URL(pattern).origin === parsed.origin; } catch { return false; } }
    return parsed.hostname === pattern.toLowerCase();
  });
}
