import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class CommandChannel {
  constructor(stateDir, { maxQueue = 32, persistBodies = false } = {}) {
    this.commands = new Map();
    this.waiters = new Set();
    this.maxQueue = maxQueue;
    this.persistBodies = persistBodies;
    this.dir = join(stateDir, 'commands');
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.timer = setInterval(() => this.sweep(), 1000);
    this.timer.unref();
    this.polling = false;
    this.lastPoll = 0;
    this.control = false;
  }
  audit(command) {
    const row = { id: command.id, type: command.type, sessionId: command.sessionId, status: command.status,
      intent: command.intent?.slice(0, 120), paramsKeys: Object.keys(command.params), updatedAt: Date.now() };
    if (this.persistBodies) { row.params = command.params; row.result = command.result; }
    writeFileSync(join(this.dir, `${command.id}.json`), JSON.stringify(row), { mode: 0o600 });
    appendFileSync(join(this.dir, 'commands.log'), JSON.stringify(row) + '\n', { mode: 0o600 });
  }
  enqueue(type, params, { sessionId, intent, timeoutMs = 30000, signal } = {}) {
    if (this.closed) return Promise.reject(new Error('Browser channel closed'));
    if (!intent?.trim()) return Promise.reject(new Error('intent is required'));
    if (signal?.aborted) return Promise.reject(new Error('Command aborted'));
    const pending = [...this.commands.values()].filter(c => ['queued', 'leased'].includes(c.status));
    if (pending.length >= this.maxQueue) return Promise.reject(new Error('Browser command queue full'));
    timeoutMs = Math.max(1000, Math.min(205000, timeoutMs));
    const id = randomUUID();
    const watchdogMs = Math.max(10000, Math.min(210000, timeoutMs + 5000));
    let resolve, reject;
    const promise = new Promise((a, b) => { resolve = a; reject = b; });
    const c = { id, type, params, sessionId, intent, timeoutMs, watchdogMs,
      createdAt: Date.now(), deadline: Date.now() + watchdogMs + 20000, status: 'queued', attempt: 0, resolve, reject };
    this.commands.set(id, c);
    c.abort = () => this.finish(c, 'cancelled', undefined, 'Command aborted');
    c.signal = signal;
    signal?.addEventListener('abort', c.abort, { once: true });
    this.audit(c);
    this.wake();
    return promise;
  }
  wake() { for (const wake of this.waiters) wake(); }
  lease() {
    this.sweep();
    const c = [...this.commands.values()].find(c => c.status === 'queued');
    if (!c) return null;
    c.status = 'leased'; c.attempt++;
    c.leaseId = randomUUID();
    c.leasedUntil = Date.now() + Math.min(225000, c.watchdogMs + 15000);
    c.deadline = Math.max(c.deadline, c.leasedUntil + 1000);
    this.audit(c);
    return { id: c.id, type: c.type, params: c.params, sessionId: c.sessionId,
      intent: c.intent, timeoutMs: c.timeoutMs, watchdogMs: c.watchdogMs, leaseId: c.leaseId };
  }
  async poll({ control = false, waitMs = 12000, signal } = {}) {
    this.lastPoll = Date.now(); this.control = control; this.polling = true;
    try {
      if (!control || this.closed) return null;
      const first = this.lease();
      if (first) return first;
      await new Promise(resolve => {
        let timer;
        const wake = () => { clearTimeout(timer); this.waiters.delete(wake); signal?.removeEventListener('abort', wake); resolve(); };
        timer = setTimeout(wake, Math.max(2000, Math.min(20000, waitMs)));
        this.waiters.add(wake); signal?.addEventListener('abort', wake, { once: true });
        if (signal?.aborted) wake();
      });
      return signal?.aborted ? null : this.lease();
    } finally { this.polling = false; }
  }
  finish(c, status, result, error) {
    if (!['queued', 'leased'].includes(c.status)) return false;
    c.status = status; c.result = result;
    c.signal?.removeEventListener('abort', c.abort);
    this.audit(c);
    if (status === 'done') c.resolve(result); else c.reject(new Error(error ?? status));
    return true;
  }
  result(id, { leaseId, result, error }) {
    const c = this.commands.get(id);
    if (!c || c.status !== 'leased' || c.leaseId !== leaseId) return false;
    return this.finish(c, error ? 'error' : 'done', result, error);
  }
  sweep() {
    const now = Date.now();
    for (const c of this.commands.values()) {
      if (c.status === 'leased' && now >= c.leasedUntil) {
        if (c.attempt >= 2) this.finish(c, 'timeout', undefined, 'Browser lease expired twice');
        else { c.status = 'queued'; c.deadline = now + c.watchdogMs + 20000; this.audit(c); this.wake(); }
      } else if (c.status === 'queued' && now >= c.deadline) this.finish(c, 'timeout', undefined, 'Browser did not poll in time; enable AP/FSD');
    }
    this.prune();
  }
  prune() {
    for (const [id, c] of this.commands) if (!['queued', 'leased'].includes(c.status) && Date.now() - c.createdAt > 300000) this.commands.delete(id);
  }
  status() {
    return { polling: this.polling || Date.now() - this.lastPoll < 20000, extensionControl: this.control,
      lastPoll: this.lastPoll, queue: [...this.commands.values()].map(c => ({ id: c.id, type: c.type, status: c.status, sessionId: c.sessionId })) };
  }
  close() {
    this.closed = true; clearInterval(this.timer); this.wake();
    for (const c of this.commands.values()) this.finish(c, 'cancelled', undefined, 'Pi host closed');
  }
}
