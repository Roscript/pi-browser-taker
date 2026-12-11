import { normalizeMode, isHiddenPickTitle } from './drive-mode.js';
import { LaneScheduler } from './lane-scheduler.js';
import { CaptureStore } from './capture-store.js';
import { CommandExecutor } from './command-executor.js';
import { downloadTweetVideo } from './video-download.js';
import { stitchTweetPhotos } from './photo-stitch.js';

const captures = new CaptureStore({ storage: chrome.storage.session });
const ready = captures.restore();
const scheduler = new LaneScheduler();
let instances = [], lockedId = null, lastPickTab, lastPollAt = 0, syncing = false;
const workers = new Map(), pairs = new Map();
const HUB = 'http://127.0.0.1:8790';
async function settings() { const s = await chrome.storage.sync.get({ agentControl: 'OFF', allowedOrigins: '', truncateHtmlChars: 80000, translateLanguage: '简体中文', translateModel: '' }); return { ...s, agentControl: normalizeMode(s.agentControl) }; }
const executor = new CommandExecutor({ captures, getSettings: settings, getLastPickTab: () => lastPickTab });

async function discover() {
  const response = await fetch(HUB + '/instances', { signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error('Pi discovery unavailable');
  instances = (await response.json()).instances ?? [];
  const visible = instances.filter(i => !i.hidden && !isHiddenPickTitle(i.title));
  if (!visible.some(i => i.id === lockedId)) lockedId = visible[0]?.id ?? null;
  return instances;
}
async function pair(instance) {
  const cached = pairs.get(instance.id);
  if (cached && cached.port === instance.port && cached.tokenHint === instance.tokenHint) return cached;
  const response = await fetch(`http://127.0.0.1:${instance.port}/pair`, { signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error('Pairing failed');
  const paired = { ...(await response.json()), tokenHint: instance.tokenHint };
  pairs.set(instance.id, paired); return paired;
}
async function request(instance, path, body) {
  const paired = await pair(instance);
  const response = await fetch(`http://127.0.0.1:${instance.port}${path}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-BAP-Token': paired.token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120000) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Pi request failed'); return result;
}
async function record(command, result, error) {
  const { commandHistory = [] } = await chrome.storage.session.get('commandHistory');
  commandHistory.push({ id: command.id, type: command.type, intent: command.intent?.slice(0, 120), sessionId: command.sessionId, timestamp: Date.now(), status: error ? 'error' : 'done', error });
  await chrome.storage.session.set({ commandHistory: commandHistory.slice(-100) });
}
let reloadPending = false;
async function poll(instance, controller) {
  let failures = 0;
  while (!controller.signal.aborted) {
    try {
      const paired = await pair(instance);
      const response = await fetch(`http://127.0.0.1:${instance.port}/commands/poll?control=1`, { headers: { 'X-BAP-Token': paired.token }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]) });
      if (!response.ok) { pairs.delete(instance.id); throw new Error('Pi poll failed'); }
      const { command } = await response.json(); failures = 0; lastPollAt = Date.now();
      if (command && !controller.signal.aborted) {
        // Execution is independent of the poll loop: waits/sniffs do not stop other lanes.
        command.instanceId = instance.id;
        // Acknowledge the current lease before tearing down the worker.
        if (command.type === 'reload_extension') {
          const path = `/command/${command.id}/result`;
          const leaseId = command.leaseId;
          const mode = (await settings()).agentControl;
          if (mode === 'OFF' || (mode === 'AP' && instance.id !== lockedId) || controller.signal.aborted || reloadPending || !command.intent?.trim()) {
            await request(instance, path, { leaseId, error: 'Extension reload unavailable or missing intent' });
            continue;
          }
          reloadPending = true;
          try {
            const result = { reloading: true };
            await record(command, result);
            const receipt = await request(instance, path, { leaseId, result });
            if (receipt.accepted) {
              // Release the keepalive document and the other outstanding polls.
              for (const worker of workers.values()) worker.abort();
              await offscreen(false).catch(() => {});
              chrome.runtime.reload();
              return;
            }
          } finally {
            reloadPending = false;
          }
          continue;
        }
        void scheduler.submit(command, (c, env) => executor.execute(c, env)).then(
          async result => { await record(command, result); await request(instance, `/command/${command.id}/result`, { leaseId: command.leaseId, result }); },
          async error => { await record(command, undefined, error.message); await request(instance, `/command/${command.id}/result`, { leaseId: command.leaseId, error: error.message }); },
        ).catch(() => {});
      }
    } catch {
      if (controller.signal.aborted) break;
      failures++;
      if (failures >= 3) break;
      await new Promise(r => setTimeout(r, Math.min(60000, 1000 * 2 ** failures)));
    }
  }
  if (workers.get(instance.id) === controller) workers.delete(instance.id);
}
async function offscreen(enabled) {
  const exists = await chrome.offscreen.hasDocument();
  if (enabled && !exists) await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['WORKERS'], justification: 'Keep local Pi command polling alive while browser control is enabled.' });
  if (!enabled && exists) await chrome.offscreen.closeDocument();
}
async function reconcile() {
  if (syncing || reloadPending) return; syncing = true;
  try {
    const s = await settings(); await discover();
    const desired = s.agentControl === 'FSD' ? instances : s.agentControl === 'AP' ? instances.filter(i => i.id === lockedId) : [];
    for (const [id, controller] of workers) if (!desired.some(i => i.id === id)) { controller.abort(); workers.delete(id); }
    for (const instance of desired) if (!workers.has(instance.id)) { const c = new AbortController(); workers.set(instance.id, c); void poll(instance, c); }
    if (s.agentControl === 'OFF' && instances[0]) await request(instances[0], '/commands/poll?control=0').catch(() => {});
    await offscreen(s.agentControl !== 'OFF');
    const target = { instanceId: lockedId, mode: s.agentControl, level: desired.length || s.agentControl === 'OFF' ? 'ok' : 'missing' };
    await fetch(HUB + '/extension-target', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target) }).catch(() => {});
    // A pending picker failure owns the badge until the popup explains it.
    await chrome.action.setBadgeText({ text: lastStartError ? '!' : s.agentControl === 'OFF' ? '' : s.agentControl });
    await chrome.action.setBadgeBackgroundColor({ color: lastStartError ? '#b3261e' : s.agentControl === 'AP' ? '#409875' : '#277f9c' });
  } catch { await chrome.action.setBadgeText({ text: '' }); }
  finally { syncing = false; }
}
let lastStartError = null;
async function setStartBadge(text) { try { await chrome.action.setBadgeText({ text }); if (text) await chrome.action.setBadgeBackgroundColor({ color: '#b3261e' }); } catch {} }
// Tabs opened before an extension reload keep an orphaned content script, so a
// plain sendMessage fails and the shortcut looks dead. Inject the current script
// and retry once; report the failure instead of swallowing it.
async function startPicker(tab) {
  if (!tab?.id || !/^https?:/.test(tab.url || '')) { lastStartError = '当前标签页不是网页，无法选取元素'; await setStartBadge('!'); return { ok: false, error: lastStartError }; }
  try {
    await chrome.tabs.sendMessage(tab.id, { type: 'BAP_START_PICKER' });
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      await chrome.tabs.sendMessage(tab.id, { type: 'BAP_START_PICKER' });
    } catch (error) {
      lastStartError = `无法在此页面启动选取：${error.message}`; await setStartBadge('!'); return { ok: false, error: lastStartError };
    }
  }
  lastStartError = null; await setStartBadge(''); void reconcile(); return { ok: true };
}
chrome.commands.onCommand.addListener(async command => { if (command === 'start-picker') await startPicker((await chrome.tabs.query({ active: true, currentWindow: true }))[0]); });
chrome.runtime.onInstalled.addListener(() => { chrome.contextMenus.create({ id: 'bap-start', title: 'Start Picker', contexts: ['all'], documentUrlPatterns: ['http://*/*', 'https://*/*'] }); void reconcile(); });
chrome.contextMenus.onClicked.addListener((info, tab) => { if (info.menuItemId === 'bap-start') void startPicker(tab); });
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'sync' && changes.agentControl) void reconcile(); });
chrome.alarms.create('bap-discovery', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(() => void reconcile());
setInterval(() => { if (Date.now() - lastPollAt > 55000) { for (const c of workers.values()) c.abort(); workers.clear(); } void reconcile(); }, 4000);

async function screenshot(sender, crop) {
  const [active] = await chrome.tabs.query({ active: true, windowId: sender.tab.windowId });
  if (active?.id !== sender.tab.id) throw new Error('Picker screenshot requires the selected active tab');
  let url;
  try { url = await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' }); }
  catch { url = 'data:image/png;base64,' + await executor.withDebugger(sender.tab.id, async send => (await send('Page.captureScreenshot', { format: 'png' })).data); }
  if (!crop) return url;
  const bitmap = await createImageBitmap(await (await fetch(url)).blob());
  const scale = bitmap.width / crop.viewportWidth;
  const x = Math.max(0, Math.floor(crop.x * scale)), y = Math.max(0, Math.floor(crop.y * scale));
  const width = Math.max(1, Math.min(bitmap.width - x, Math.ceil(crop.width * scale)));
  const height = Math.max(1, Math.min(bitmap.height - y, Math.ceil(crop.height * scale)));
  const canvas = new OffscreenCanvas(width, height); canvas.getContext('2d').drawImage(bitmap, x, y, width, height, 0, 0, width, height); bitmap.close();
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const bytes = new Uint8Array(await blob.arrayBuffer()); let binary = ''; for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return 'data:image/png;base64,' + btoa(binary);
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  void (async () => {
    await ready;
    if (message.type === 'BAP_PHOTO_STITCH') return stitchTweetPhotos(message, sender, await settings());
    if (message.type === 'BAP_VIDEO_DOWNLOAD' || message.type === 'BAP_VIDEO_DOWNLOAD_STATUS') return downloadTweetVideo(message, sender, await settings());
    if (message.type === 'BAP_KEEPALIVE_PING') { void reconcile(); return { ok: true }; }
    if (message.type === 'BAP_CAPTURE') {
      const session = captures.sessions.get(message.sessionId);
      if (!sender.tab || !session || session.tabId !== sender.tab.id) throw new Error('Unknown capture sender');
      if (!/^https?:\/\//i.test(message.data?.url || '')) return { ignored: true };
      await captures.add(message.sessionId, message.data); return { ok: true };
    }
    if (message.type === 'BAP_STATE') { await discover(); return { instances: instances.filter(i => !i.hidden && !isHiddenPickTitle(i.title)), lockedId, settings: await settings(), startError: lastStartError }; }
    if (message.type === 'BAP_LOCK') { if (sender.tab) throw new Error('Lock changes require extension UI'); lockedId = message.id; void reconcile(); return { lockedId }; }
    if (message.type === 'BAP_START_PICKER_TAB') {
      const tab = message.tabId ? await chrome.tabs.get(message.tabId) : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
      return startPicker(tab);
    }
    if (message.type === 'BAP_CLEAR_START_ERROR') { lastStartError = null; void reconcile(); return { ok: true }; }
    if (message.type === 'BAP_SCREENSHOT') return { dataUrl: await screenshot(sender, message.crop) };
    if (message.type === 'BAP_PICK') {
      if (!sender.tab) throw new Error('Pick must come from a tab');
      await discover(); const target = instances.find(i => i.id === (message.targetId || lockedId)); if (!target || target.hidden) throw new Error('No live Pi target');
      lastPickTab = sender.tab.id;
      const payload = { ...message.payload, tabId: sender.tab.id, targetSessionId: target.sessionId, page: { ...message.payload.page, url: sender.tab.url, origin: new URL(sender.tab.url).origin } };
      return request(target, '/agent-pick', payload);
    }
    if (message.type === 'BAP_TRANSLATE') {
      await discover(); const target = instances.find(i => i.id === (message.targetId || lockedId)); if (!target) throw new Error('No live Pi target');
      const s = await settings(); return request(target, '/translate', { paragraphs: message.paragraphs, language: s.translateLanguage, model: s.translateModel });
    }
    if (message.type === 'BAP_TRANSLATE_MODELS') { await discover(); const target = instances.find(i => i.id === lockedId); return target ? request(target, '/translate/models') : []; }
    throw new Error('Unknown message');
  })().then(value => respond({ ok: true, value }), error => respond({ ok: false, error: error.message }));
  return true;
});
void reconcile();
