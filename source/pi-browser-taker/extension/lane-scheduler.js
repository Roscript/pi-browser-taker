export class LaneScheduler {
  constructor({ maxConcurrent = 8, maxLaneQueue = 32, maxQueued = 128 } = {}) {
    this.maxConcurrent = maxConcurrent; this.maxLaneQueue = maxLaneQueue; this.maxQueued = maxQueued;
    this.lanes = new Map(); this.tabs = new Map(); this.active = 0;
  }
  submit(command, executor) {
    const key = command.sessionId || `inst:${command.instanceId || 'manual'}`;
    const lane = this.lanes.get(key) || { queue: [], running: false }; this.lanes.set(key, lane);
    const queued = [...this.lanes.values()].reduce((sum, l) => sum + l.queue.length, 0);
    if (lane.queue.length >= this.maxLaneQueue || queued >= this.maxQueued) return Promise.reject(new Error('Lane queue full'));
    return new Promise((resolve, reject) => { lane.queue.push({ command, executor, resolve, reject, key }); this.pump(); });
  }
  pump() {
    for (const [key, lane] of this.lanes) {
      if (this.active >= this.maxConcurrent) return;
      if (lane.running || !lane.queue.length) continue;
      const job = lane.queue.shift(); lane.running = true; this.active++;
      // Move active lane to the end for round-robin fairness.
      this.lanes.delete(key); this.lanes.set(key, lane);
      void this.run(job).finally(() => {
        lane.running = false; this.active--;
        if (!lane.queue.length) this.lanes.delete(key);
        this.pump();
      });
    }
  }
  async run(job) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Browser command watchdog expired')), job.command.watchdogMs ?? 35000);
    let lockedTab;
    const claimTab = async id => {
      while (this.tabs.has(id) && this.tabs.get(id) !== job.key) {
        controller.signal.throwIfAborted(); await new Promise(r => setTimeout(r, 30));
      }
      controller.signal.throwIfAborted(); this.tabs.set(id, job.key); lockedTab = id;
    };
    const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }));
    try { job.resolve(await Promise.race([job.executor(job.command, { signal: controller.signal, claimTab }), aborted])); }
    catch (error) { job.reject(error); }
    finally { clearTimeout(timer); if (lockedTab !== undefined && this.tabs.get(lockedTab) === job.key) this.tabs.delete(lockedTab); }
  }
}
