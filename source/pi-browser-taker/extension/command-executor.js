const readActions = new Set(['dom', 'snapshot', 'screenshot', 'wait', 'wait_network', 'network_cdp', 'console']);
const isWeb = url => /^https?:\/\//i.test(url || '');

// Serialized into the page MAIN world. Keep all page-side helpers inside this function.
export async function pageAction(type, p) {
  const roots = [document];
  const collect = root => {
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) { roots.push(el.shadowRoot); collect(el.shadowRoot); }
      if (el.tagName === 'IFRAME') { try { if (el.contentDocument) { roots.push(el.contentDocument); collect(el.contentDocument); } } catch {} }
    }
  };
  collect(document);
  const query = () => {
    if (p.xpath) { for (const root of roots) { const doc = root.ownerDocument || root; try { const el = doc.evaluate(p.xpath, root, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue; if (el) return el; } catch {} } }
    for (const root of roots) {
      if (p.selector || p.id) { const el = root.querySelector(p.selector || '#' + CSS.escape(p.id)); if (el) return el; }
      if (p.role || p.name) {
        const elements = [...root.querySelectorAll('button,a,input,select,textarea,[role]')];
        const el = elements.find(el => (!p.role || el.getAttribute('role') === p.role || (p.role === 'button' && el.tagName === 'BUTTON')) &&
          (!p.name || (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || '').trim().includes(p.name)));
        if (el) return el;
      }
    }
    if (Number.isFinite(p.x) && Number.isFinite(p.y)) return document.elementFromPoint(p.x, p.y);
    return null;
  };
  const describe = el => ({ tag: el.tagName.toLowerCase(), id: el.id, role: el.getAttribute('role'),
    name: (el.getAttribute('aria-label') || el.innerText || el.getAttribute('placeholder') || '').slice(0, 500),
    rect: (() => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })() });
  if (type === 'dom') return { url: location.href, title: document.title, text: document.body.innerText.slice(0, p.maxChars || 24000), html: p.includeHtml ? document.documentElement.outerHTML.slice(0, p.maxChars || 24000) : undefined };
  if (type === 'snapshot') return roots.flatMap(root => [...root.querySelectorAll('a,button,input,textarea,select,[role],[tabindex]')]).filter(el => el.getBoundingClientRect().width > 0).slice(0, 400).map(describe);
  if (type === 'eval') { const value = await new Function(p.script)(); return value === undefined ? null : value; }
  if (type === 'fetch') {
    const url = new URL(p.url, location.href);
    if (url.origin !== location.origin) throw new Error('browser_fetch defaults to same origin');
    const headers = { ...(p.headers || {}) };
    const authorization = globalThis.__BAP_AUTH?.[url.origin];
    if (authorization && !Object.keys(headers).some(k => k.toLowerCase() === 'authorization')) headers.Authorization = authorization;
    const response = await fetch(url.href, { method: p.method || 'GET', headers, body: p.body, credentials: 'include' });
    return { url: response.url, status: response.status, headers: Object.fromEntries(response.headers), body: (await response.text()).slice(0, p.maxChars || 24000) };
  }
  if (type === 'scroll') {
    const el = query() || window; el.scrollBy({ left: p.dx || 0, top: p.dy ?? 500, behavior: 'instant' }); return { scrolled: true };
  }
  if (type === 'wait_network') {
    const deadline = Date.now() + Math.min(p.timeoutMs || 10000, 60000);
    while (globalThis.__BAP_NETWORK_ACTIVE > 0) { if (Date.now() > deadline) throw new Error('Network idle timed out'); await new Promise(r => setTimeout(r, 100)); }
    return { idle: true, instrumented: globalThis.__BAP_NETWORK_ACTIVE !== undefined };
  }
  const deadline = Date.now() + Math.min(p.timeoutMs || 10000, 200000);
  let el = query();
  if (type === 'wait') {
    while (!el || (p.visible && !el.getBoundingClientRect().width)) { if (Date.now() > deadline) throw new Error('Element wait timed out'); await new Promise(r => setTimeout(r, 100)); el = query(); }
    return describe(el);
  }
  if (!el) throw new Error('Element not found; use selector, id, xpath, role/name, or x/y');
  if (type === 'locate') { el.scrollIntoView({ block: 'center', inline: 'center' }); return describe(el); }
  if (type === 'click') { el.click(); return { clicked: true }; }
  if (type === 'hover') { el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); return { hovered: true }; }
  if (type === 'type') {
    el.focus();
    if (el.isContentEditable) el.textContent = p.text;
    else { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set; if (!setter) throw new Error('Element is not editable'); setter.call(el, p.text); }
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return { typed: true };
  }
  if (type === 'press') { el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: p.key, bubbles: true })); el.dispatchEvent(new KeyboardEvent('keyup', { key: p.key, bubbles: true })); return { pressed: p.key }; }
  if (type === 'select_options') {
    if (el.tagName === 'SELECT') {
      if (p.value !== undefined) { const values = Array.isArray(p.value) ? p.value : [p.value]; for (const option of el.options) option.selected = values.includes(option.value); el.dispatchEvent(new Event('change', { bubbles: true })); }
      return [...el.options].map(o => ({ label: o.label, value: o.value, selected: o.selected }));
    }
    if (!p.readOnly) el.click();
    return roots.flatMap(root => [...root.querySelectorAll('[role=option]')]).map(describe);
  }
  if (type === 'select_probe') {
    el.click();
    const rows = [];
    for (const prefix of p.prefixes || ['a', 'b', 'c', 'd']) {
      const input = roots.flatMap(root => [...root.querySelectorAll('input[role=combobox],input')]).find(e => e.getBoundingClientRect().width);
      if (input) { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; setter.call(input, prefix); input.dispatchEvent(new Event('input', { bubbles: true })); }
      await new Promise(r => setTimeout(r, 200));
      rows.push(...roots.flatMap(root => [...root.querySelectorAll('[role=option]')]).map(describe));
      const list = roots.flatMap(root => [...root.querySelectorAll('[role=listbox]')])[0]; if (list) list.scrollTop = list.scrollHeight;
    }
    return [...new Map(rows.map(r => [r.name, r])).values()];
  }
  throw new Error(`Unsupported page action: ${type}`);
}

export function installSniffer(sessionId, durationMs, maxChars) {
  const fetchOriginal = window.fetch;
  const openOriginal = XMLHttpRequest.prototype.open;
  const sendOriginal = XMLHttpRequest.prototype.send;
  let stopped = false;
  window.__BAP_NETWORK_ACTIVE ??= 0;
  const report = data => window.postMessage({ source: 'BAP_CAPTURE', sessionId, data }, location.origin);
  const wrapper = async function(...args) {
    window.__BAP_NETWORK_ACTIVE++;
    try {
      const request = args[0];
      const url = new URL(typeof request === 'string' || request instanceof URL ? request : request.url, location.href);
      const headers = new Headers(args[1]?.headers || request?.headers);
      if (headers.has('authorization')) { window.__BAP_AUTH ??= {}; window.__BAP_AUTH[url.origin] = headers.get('authorization'); }
      const response = await fetchOriginal.apply(this, args);
      if (!stopped) void response.clone().text().then(body => report({ url: response.url, method: args[1]?.method || args[0]?.method || 'GET', status: response.status, body: body.slice(0, maxChars) })).catch(() => {});
      return response;
    } finally { window.__BAP_NETWORK_ACTIVE--; }
  };
  const open = function(method, url, ...rest) { this.__bapRequest = { method, url: new URL(url, location.href).href }; return openOriginal.call(this, method, url, ...rest); };
  const send = function(...args) {
    window.__BAP_NETWORK_ACTIVE++;
    this.addEventListener('loadend', () => {
      window.__BAP_NETWORK_ACTIVE--;
      if (!stopped) { let body = ''; try { body = this.responseType === '' || this.responseType === 'text' ? this.responseText : JSON.stringify(this.response); } catch {}
        report({ ...this.__bapRequest, status: this.status, body: String(body).slice(0, maxChars) }); }
    }, { once: true });
    return sendOriginal.apply(this, args);
  };
  window.fetch = wrapper; XMLHttpRequest.prototype.open = open; XMLHttpRequest.prototype.send = send;
  setTimeout(() => { stopped = true; if (window.fetch === wrapper) window.fetch = fetchOriginal;
    if (XMLHttpRequest.prototype.open === open) XMLHttpRequest.prototype.open = openOriginal;
    if (XMLHttpRequest.prototype.send === send) XMLHttpRequest.prototype.send = sendOriginal; }, durationMs);
  return { armed: true, sessionId };
}

export class CommandExecutor {
  constructor({ captures, getSettings, getLastPickTab }) { this.captures = captures; this.getSettings = getSettings; this.getLastPickTab = getLastPickTab; this.debugLocks = new Map(); this.groupWrites = Promise.resolve(); }

  async isPiTab(tab) {
    if (!Number.isInteger(tab.groupId) || tab.groupId < 0) return false;
    const group = await chrome.tabGroups.get(tab.groupId).catch(() => null);
    return group?.title === 'pi' && group.windowId === tab.windowId;
  }

  async requirePiTab(tab) {
    if (!(await this.isPiTab(tab))) throw new Error('Write actions require a tab in the pi group. Use browser_tabs_create to open a grouped tab.');
  }

  openPiTab(p, signal) {
    const operation = this.groupWrites.then(async () => {
      signal.throwIfAborted();
      let tab;
      try {
        const [window] = p.windowId === undefined ? await chrome.windows.getAll({ windowTypes: ['normal'] }) : [await chrome.windows.get(p.windowId)];
        if (!window || window.type !== 'normal') throw new Error('Open a normal browser window before using Pi background tabs');
        tab = await chrome.tabs.create({ url: 'about:blank', active: false, windowId: window.id });
        const [group] = await chrome.tabGroups.query({ windowId: tab.windowId, title: 'pi' });
        const groupId = await chrome.tabs.group(group ? { tabIds: [tab.id], groupId: group.id } : { tabIds: [tab.id] });
        if (!group) await chrome.tabGroups.update(groupId, { title: 'pi' });
        await this.requirePiTab(await chrome.tabs.get(tab.id));
        signal.throwIfAborted();
        return await chrome.tabs.update(tab.id, { url: p.url });
      } catch (error) {
        if (tab?.id !== undefined) await chrome.tabs.remove(tab.id).catch(() => {});
        throw error;
      }
    });
    this.groupWrites = operation.catch(() => {});
    return operation;
  }
  async withDebugger(tabId, run) {
    const previous = this.debugLocks.get(tabId) || Promise.resolve();
    let release; const next = new Promise(r => { release = r; }); this.debugLocks.set(tabId, next);
    await previous;
    const target = { tabId };
    try { await chrome.debugger.attach(target, '1.3'); return await run((method, params = {}) => chrome.debugger.sendCommand(target, method, params)); }
    finally { await chrome.debugger.detach(target).catch(() => {}); release(); if (this.debugLocks.get(tabId) === next) this.debugLocks.delete(tabId); }
  }
  async page(tabId, type, p) {
    try {
      const rows = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, world: 'MAIN', func: pageAction, args: [type, p] });
      const values = rows.filter(r => r.result !== undefined).map(r => r.result);
      return values.length === 1 ? values[0] : values;
    } catch (error) {
      if (type !== 'eval' || !/trusted|csp|eval|function/i.test(error.message)) throw error;
      return this.withDebugger(tabId, async send => {
        const r = await send('Runtime.evaluate', { expression: `(async()=>{${p.script}\n})()`, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value;
      });
    }
  }
  async resolveTab(p) {
    if (p.tabId !== undefined) return chrome.tabs.get(p.tabId);
    const tabs = await chrome.tabs.query({});
    return (p.urlIncludes && tabs.find(t => t.url?.includes(p.urlIncludes))) ||
      tabs.find(t => t.id === this.getLastPickTab()) || tabs.find(t => t.active && /^https?:/.test(t.url || ''));
  }
  async execute(command, { signal, claimTab }) {
    const { type, params: p } = command;
    const settings = await this.getSettings();
    if (['tabs', 'ping'].includes(type)) return type === 'ping' ? { ok: true, version: '0.29.1' } : (await chrome.tabs.query({})).filter(t => isWeb(t.url)).map(t => ({ id: t.id, windowId: t.windowId, groupId: t.groupId, active: t.active, title: t.title, url: t.url }));
    if (settings.agentControl === 'OFF') throw new Error('Browser control is OFF');
    if (!command.intent?.trim()) throw new Error('intent is required');
    if (type === 'window_create' || type === 'window_update') throw new Error('Pi runs in the background. Use browser_tabs_create to open a background tab in the pi group.');
    if (['navigate', 'tabs_create'].includes(type) && !isWeb(p.url)) throw new Error('Destination must be an HTTP(S) page');
    if (type === 'tabs_create') return this.openPiTab(p, signal);
    if (type === 'downloads') return (await chrome.downloads.search({ limit: Math.min(p.limit || 30, 100) })).filter(d => isWeb(d.url)).map(d => ({ id: d.id, url: d.url, filename: d.filename.split(/[\\/]/).pop(), state: d.state, bytesReceived: d.bytesReceived }));
    if (type === 'network_capture_list') return this.captures.index(p.sessionId);
    if (type === 'network_capture_get') return this.captures.get(p.captureId, p.consume !== false);
    if (type === 'network_capture_delete') return this.captures.delete(p);
    const tab = await this.resolveTab(p);
    if (!tab) {
      if (type === 'navigate') return this.openPiTab(p, signal);
      throw new Error('No http(s) tab found');
    }
    await claimTab(tab.id); signal.throwIfAborted();
    const fresh = await chrome.tabs.get(tab.id);
    if (type === 'navigate') {
      if (!(await this.isPiTab(fresh)) || fresh.active) return this.openPiTab({ ...p, windowId: fresh.windowId }, signal);
      if (fresh.url === p.url) return { noop: true, url: fresh.url };
      return chrome.tabs.update(tab.id, { url: p.url });
    }
    const readOnly = readActions.has(type) || (type === 'select_options' && p.value === undefined && !p.clickOpen);
    if (readOnly) {
      if (!isWeb(fresh.url)) throw new Error('Read actions require an HTTP(S) page');
    } else {
      await this.requirePiTab(fresh);
      if (fresh.active && (await chrome.windows.get(fresh.windowId)).focused) throw new Error('Write actions require a background pi tab');
    }
    signal.throwIfAborted();
    if (type === 'reload') { await chrome.tabs.reload(tab.id); return { reloaded: true }; }
    if (type === 'back') { await (p.forward ? chrome.tabs.goForward(tab.id) : chrome.tabs.goBack(tab.id)); return { navigated: true }; }
    if (type === 'tab_close') {
      const ids = p.tabIds || [tab.id];
      for (const id of ids) {
        const item = await chrome.tabs.get(id);
        await this.requirePiTab(item);
        if (item.active) throw new Error('Pi only closes background tabs');
      }
      await chrome.tabs.remove(ids);
      return { closed: true };
    }
    if (type === 'window_close') {
      const windowId = p.windowId ?? tab.windowId;
      if ((await chrome.windows.get(windowId)).focused) throw new Error('Pi only closes background windows');
      const items = await chrome.tabs.query({ windowId });
      if (!items.length) throw new Error('No tabs in the target window');
      for (const item of items) await this.requirePiTab(item);
      await chrome.windows.remove(windowId);
      return { closed: true };
    }
    if (type === 'screenshot') {
      const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
      let data;
      if (active?.id === tab.id) { try { data = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }); } catch {} }
      if (!data) data = await this.withDebugger(tab.id, async send => (await send('Page.captureScreenshot', { format: 'png' })).data);
      return { image: { data: data.replace(/^data:image\/png;base64,/, ''), mimeType: 'image/png' } };
    }
    if (type === 'network_sniff') {
      const durationMs = Math.max(100, Math.min(60000, p.durationMs ?? 8000));
      const sessionId = await this.captures.create(tab.id, p.ttlMs);
      await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, world: 'MAIN', func: installSniffer, args: [sessionId, durationMs, 6000000] });
      if (p.clickOpen) await this.page(tab.id, 'click', p);
      if (p.clickOpen === false) return { sessionId, armed: true, durationMs };
      await new Promise((resolve, reject) => { const timer = setTimeout(resolve, durationMs); signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true }); });
      return { sessionId, captures: this.captures.index(sessionId) };
    }
    if (type === 'network_cdp') return this.networkCdp(tab.id, p, signal);
    if (type === 'console') return this.console(tab.id, p, signal);
    if (type === 'dialog') return this.withDebugger(tab.id, send => send('Page.handleJavaScriptDialog', { accept: p.accept !== false, promptText: p.text }));
    if (type === 'upload') return this.upload(tab.id, p);
    if (p.trusted && ['click', 'hover', 'press', 'type'].includes(type)) return this.trusted(tab.id, type, p);
    return this.page(tab.id, type, { ...p, readOnly });
  }
  async trusted(tabId, type, p) {
    const located = await this.page(tabId, 'locate', p);
    const el = Array.isArray(located) ? located[0] : located;
    return this.withDebugger(tabId, async send => {
      const x = p.x ?? el.rect.x + el.rect.width / 2, y = p.y ?? el.rect.y + el.rect.height / 2;
      if (type === 'hover') await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
      else if (type === 'click') { await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); }
      else if (type === 'type') { await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }); await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }); await send('Input.insertText', { text: p.text }); }
      else { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: p.key, code: p.key, windowsVirtualKeyCode: ({ Enter: 13, Tab: 9, Escape: 27, Backspace: 8 })[p.key] }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: p.key }); }
      return { [type]: true, trusted: true };
    });
  }
  async upload(tabId, p) {
    if (p.filesJson) {
      return (await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: (selector, files) => {
        const input = document.querySelector(selector); if (!input) throw new Error('File input not found');
        const transfer = new DataTransfer(); for (const f of files) { const bytes = Uint8Array.from(atob(f.data), c => c.charCodeAt(0)); transfer.items.add(new File([bytes], f.name, { type: f.mimeType || 'application/octet-stream' })); }
        input.files = transfer.files; input.dispatchEvent(new Event('change', { bubbles: true })); return { uploaded: transfer.files.length };
      }, args: [p.selector || 'input[type=file]', p.filesJson] }))[0].result;
    }
    return this.withDebugger(tabId, async send => { const doc = await send('DOM.getDocument'); const found = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: p.selector || 'input[type=file]' }); await send('DOM.setFileInputFiles', { nodeId: found.nodeId, files: p.paths }); return { uploaded: p.paths?.length }; });
  }
  async console(tabId, p, signal) {
    return this.withDebugger(tabId, async send => {
      const rows = [];
      const listener = (source, method, params) => { if (source.tabId === tabId && method === 'Runtime.consoleAPICalled') rows.push({ type: params.type, args: params.args.map(a => a.value ?? a.description) }); };
      chrome.debugger.onEvent.addListener(listener);
      try { await send('Runtime.enable'); await this.delay(Math.min(p.durationMs ?? 1000, 60000), signal); return rows.slice(-100); }
      finally { chrome.debugger.onEvent.removeListener(listener); }
    });
  }
  delay(ms, signal) { return new Promise((resolve, reject) => { const abort = () => { clearTimeout(timer); reject(signal.reason); }; const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms); signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort(); }); }
  async networkCdp(tabId, p, signal) {
    const sessionId = await this.captures.create(tabId, p.ttlMs);
    await this.withDebugger(tabId, async send => {
      const requests = new Map(); const writes = new Set();
      const listener = (source, method, params) => {
        if (source.tabId !== tabId) return;
        const sendFrame = (method, args) => chrome.debugger.sendCommand(source, method, args);
        if (method === 'Target.attachedToTarget') void chrome.debugger.sendCommand({ tabId, sessionId: params.sessionId }, 'Network.enable', {}).catch(() => {});
        const key = `${source.sessionId || 'main'}:${params.requestId}`;
        if (method === 'Network.requestWillBeSent') requests.set(key, { url: params.request.url, method: params.request.method });
        if (method === 'Network.responseReceived') requests.set(key, { ...requests.get(key), url: params.response.url, status: params.response.status });
        if (method === 'Network.loadingFinished' && requests.has(key)) {
          const task = sendFrame('Network.getResponseBody', { requestId: params.requestId }).then(body => this.captures.add(sessionId, { ...requests.get(key), body: body.base64Encoded ? atob(body.body) : body.body })).catch(() => {});
          writes.add(task); void task.finally(() => writes.delete(task));
        }
      };
      chrome.debugger.onEvent.addListener(listener);
      try { await send('Network.enable'); await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }); await this.delay(Math.min(p.durationMs ?? 15000, 120000), signal); await Promise.allSettled([...writes]); }
      finally { chrome.debugger.onEvent.removeListener(listener); }
    });
    return { sessionId, captures: this.captures.index(sessionId), diagnostics: { source: 'cdp', emptyHint: 'Trigger a request during the capture window; DevTools cannot own this debugger concurrently.' } };
  }
}
