export class CaptureStore {
  constructor({ maxSessions = 12, maxRows = 400, maxChars = 6000000, ttlMs = 1200000, storage } = {}) {
    this.sessions = new Map(); this.maxSessions = maxSessions; this.maxRows = maxRows;
    this.maxChars = maxChars; this.ttlMs = ttlMs; this.storage = storage;
  }
  async restore() { if (this.storage) { const saved = await this.storage.get('bapCaptures'); this.sessions = new Map(saved.bapCaptures ?? []); this.prune(); } }
  prune() {
    for (const [id, s] of this.sessions) if (Date.now() - s.createdAt > s.ttlMs) this.sessions.delete(id);
    while (this.sessions.size > this.maxSessions) this.sessions.delete(this.sessions.keys().next().value);
  }
  async save() { this.prune(); await this.storage?.set({ bapCaptures: [...this.sessions] }); }
  async create(tabId, ttlMs = this.ttlMs) {
    const id = crypto.randomUUID(); this.sessions.set(id, { tabId, createdAt: Date.now(), ttlMs: Math.max(60000, Math.min(7200000, ttlMs)), rows: [] }); await this.save(); return id;
  }
  async add(sessionId, row) {
    this.prune(); const s = this.sessions.get(sessionId); if (!s) return;
    row = { ...row, id: crypto.randomUUID(), timestamp: Date.now(), body: String(row.body ?? '').slice(0, this.maxChars) };
    s.rows.push(row);
    while (s.rows.length > this.maxRows || s.rows.reduce((n, r) => n + r.body.length, 0) > this.maxChars) s.rows.shift();
    await this.save();
  }
  index(sessionId) {
    this.prune(); const sessions = sessionId ? [[sessionId, this.sessions.get(sessionId)]] : [...this.sessions];
    return sessions.flatMap(([id, s]) => (s?.rows ?? []).map(({ body, ...row }) => ({ ...row, sessionId: id, bodyPreview: body.slice(0, 400) })));
  }
  async get(id, consume = true) {
    this.prune();
    for (const s of this.sessions.values()) { const i = s.rows.findIndex(r => r.id === id); if (i >= 0) { const row = s.rows[i]; if (consume) { s.rows.splice(i, 1); await this.save(); } return row; } }
    throw new Error('Capture not found or expired');
  }
  async delete({ captureId, sessionId }) {
    if (sessionId) this.sessions.delete(sessionId);
    else for (const s of this.sessions.values()) s.rows = s.rows.filter(r => r.id !== captureId);
    await this.save(); return { deleted: true };
  }
}
