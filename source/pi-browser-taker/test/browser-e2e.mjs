import { strict as assert } from 'node:assert';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { BrowserHost } from '../shared/host-core.mjs';

class CDP {
  constructor(url) { this.socket = new WebSocket(url); this.id = 0; this.pending = new Map(); this.socket.addEventListener('message', e => {
    const data = JSON.parse(e.data); const pending = this.pending.get(data.id); if (!pending) return; this.pending.delete(data.id);
    if (data.error) pending.reject(new Error(data.error.message)); else pending.resolve(data.result);
  }); }
  async ready() { if (this.socket.readyState !== WebSocket.OPEN) await new Promise((r, j) => { this.socket.addEventListener('open', r, { once: true }); this.socket.addEventListener('error', j, { once: true }); }); return this; }
  send(method, params = {}) { const id = ++this.id; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.socket.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; }
  close() { this.socket.close(); }
}
const profile = mkdtempSync(join(tmpdir(), 'bap-browser-'));
const stateDir = mkdtempSync(join(tmpdir(), 'bap-e2e-'));
const extensionPath = join(realpathSync(profile), 'extension');
const browserPath = process.env.BAP_TEST_BROWSER || (process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : process.platform === 'linux' ? '/usr/bin/microsoft-edge-stable' : '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
const injections = [];
let browser, worker, page, host, secondHost;
const fixture = createServer((req, res) => {
  if (req.url === '/data') { res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true,"from":"logged-in-page"}'); return; }
  if (req.url === '/worker-data') { res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true,"from":"dedicated-worker"}'); return; }
  if (req.url === '/worker.js') { res.setHeader('Content-Type', 'text/javascript'); res.end('self.postMessage({ready:true});self.onmessage=async()=>{try{const response=await fetch("/worker-data");self.postMessage({body:await response.text()})}catch(error){self.postMessage({error:String(error)})}}'); return; }
  res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>BAP Test</title><style>body{font:18px system-ui;padding:40px}button,input{padding:14px}</style><h1 id="title">Fixture page</h1><input id="name"><button id="go" onclick="document.querySelector(\'#title\').textContent=\'Clicked\';fetch(\'/data\')">Run action</button><select id="choice"><option value="first">First</option><option value="second">Second</option></select><input id="upload" type="file"><p id="para">A paragraph for picking.</p>');
});
checks: try {
  await new Promise(r => fixture.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${fixture.address().port}`;
  // Isolate discovery as well as the profile: a user's running Pi may own 8790.
  const reservation = createServer();
  await new Promise(r => reservation.listen(0, '127.0.0.1', r));
  const discoveryPort = reservation.address().port;
  await new Promise(r => reservation.close(r));
  cpSync(resolve('extension'), extensionPath, { recursive: true });
  const backgroundPath = join(extensionPath, 'background.js');
  const background = readFileSync(backgroundPath, 'utf8');
  assert.ok(background.includes('http://127.0.0.1:8790'));
  writeFileSync(backgroundPath, background.replace('http://127.0.0.1:8790', `http://127.0.0.1:${discoveryPort}`));
  host = await new BrowserHost({ session: () => ({ id: 'ses_e2e', title: 'E2E Pi' }), inject: async (batch, text) => injections.push({ batch, text }) }, { stateDir, screenshotDir: join(stateDir, 'shots'), discoveryPort }).start();
  browser = spawn(browserPath, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0', '--window-size=1280,900', `--user-data-dir=${profile}`, `--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`, url], { stdio: ['ignore', 'ignore', 'pipe'] });
  let debugPort;
  for (let i = 0; i < 100; i++) { try { debugPort = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  assert.ok(debugPort, 'Browser remote debugging started');
  let targets;
  for (let i = 0; i < 80 && !worker; i++) {
    targets = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    for (const service of targets.filter(t => t.type === 'service_worker' && /^chrome-extension:\/\/[^/]+\/background\.js$/.test(t.url))) {
      const candidate = await new CDP(service.webSocketDebuggerUrl).ready();
      await candidate.send('Runtime.enable');
      await candidate.send('Runtime.runIfWaitingForDebugger');
      if (await candidate.eval('globalThis.chrome?.runtime?.getManifest?.()?.name === "pi-browser-taker"')) {
        worker = candidate;
        break;
      }
      candidate.close();
    }
    if (!worker) await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(worker, 'BAP MV3 extension service worker loaded');
  page = await new CDP(targets.find(t => t.type === 'page' && t.url.startsWith(url)).webSocketDebuggerUrl).ready();
  await worker.eval(`chrome.storage.sync.set({agentControl:'AP',allowedOrigins:''})`);
  await new Promise(r => setTimeout(r, 2000));
  const command = (type, params = {}) => host.channel.enqueue(type, params, { sessionId: 'ses_e2e', intent: `E2E ${type}`, timeoutMs: 10000 });
  async function checkExtensionReload() {
    // Change only the isolated test copy, then verify the running code reads it.
    const oldPing = await command('ping');
    const executorPath = join(extensionPath, 'command-executor.js');
    const reloadedVersion = `${oldPing.version}-reloaded`;
    const executorSource = readFileSync(executorPath, 'utf8');
    assert.ok(executorSource.includes(`version: '${oldPing.version}'`));
    writeFileSync(executorPath, executorSource.replace(`version: '${oldPing.version}'`, `version: '${reloadedVersion}'`));
    if (process.argv.includes('--settings-button')) {
      await worker.eval('chrome.runtime.openOptionsPage()');
      const optionsUrl = await worker.eval('chrome.runtime.getURL("options.html")');
      const optionsTarget = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json())
        .find(t => t.url === optionsUrl);
      assert.ok(optionsTarget, 'extension options page opened');
      const optionsPage = await new CDP(optionsTarget.webSocketDebuggerUrl).ready();
      try {
        for (let i = 0; i < 40 && !await optionsPage.eval('!!document.querySelector("#reloadExtension") && !document.querySelector("#reloadExtension").matches(":disabled")'); i++) await new Promise(r => setTimeout(r, 100));
        await optionsPage.eval('setTimeout(() => document.querySelector("#reloadExtension").click(), 100); true');
      } finally { optionsPage.close(); }
      worker.close();
      worker = undefined;
      await new Promise(r => setTimeout(r, 500));
    } else {
      worker.close();
      worker = undefined;
      assert.deepEqual(await command('reload_extension'), { reloading: true });
    }
    assert.equal((await command('ping')).version, reloadedVersion);
    console.log('Extension reload acknowledged and updated code loaded.');
  }
  if (process.argv.includes('--reload-extension')) {
    await checkExtensionReload();
    break checks;
  }
  const tabs = await command('tabs'); const tab = tabs.find(t => t.url.startsWith(url)); assert.ok(tab);
  // The fixture tab may predate extension registration on slow startups; reload
  // once so content-script assertions test the extension, not the startup race.
  const contentScriptAlive = () => worker.eval(`chrome.tabs.sendMessage(${tab.id},{type:'BAP_PING'}).then(()=>true).catch(()=>false)`);
  if (!await contentScriptAlive()) {
    await worker.eval(`chrome.tabs.reload(${tab.id})`);
    for (let i = 0; i < 50 && !await contentScriptAlive(); i++) await new Promise(r => setTimeout(r, 100));
    assert.ok(await contentScriptAlive(), 'content script loaded into the fixture tab');
  }
  assert.ok((await command('dom', { tabId: tab.id })).url.startsWith(url));
  await assert.rejects(command('type', { tabId: tab.id, selector: '#name', text: 'blocked' }), /pi group/);
  await assert.rejects(command('eval', { tabId: tab.id, script: 'return location.href' }), /pi group/);
  const opened = await command('navigate', { tabId: tab.id, url: `${url}/data` });
  assert.notEqual(opened.id, tab.id);
  assert.equal(await worker.eval(`chrome.tabGroups.get(${opened.groupId}).then(g => g.title)`), 'pi');
  const another = await command('tabs_create', { windowId: opened.windowId, url: `${url}/data`, active: true });
  assert.equal(another.groupId, opened.groupId);
  assert.equal(another.active, false);
  await assert.rejects(command('window_create', { url }), /background/);
  await assert.rejects(command('tab_close', { tabId: opened.id, tabIds: [opened.id, tab.id] }), /pi group/);
  await worker.eval(`chrome.tabs.group({tabIds:[${tab.id}],groupId:${opened.groupId}})`);
  await assert.rejects(command('type', { tabId: tab.id, selector: '#name', text: 'foreground' }), /background pi tab/);
  await worker.eval(`chrome.tabs.update(${opened.id},{active:true})`);
  await command('type', { tabId: tab.id, selector: '#name', text: 'Pi typed this' });
  assert.equal(await page.eval('document.querySelector("#name").value'), 'Pi typed this');
  const options = await command('select_options', { tabId: tab.id, selector: '#choice', value: 'second' });
  assert.deepEqual(options, [{ label: 'First', value: 'first', selected: false }, { label: 'Second', value: 'second', selected: true }]);
  assert.equal(await page.eval('document.querySelector("#choice").value'), 'second');
  const fileName = 'fixture-ü.txt', fileContent = 'Uploaded through filesJson: π\n';
  assert.equal((await command('upload', { tabId: tab.id, selector: '#upload', filesJson: [{ name: fileName, data: Buffer.from(fileContent).toString('base64'), mimeType: 'text/plain' }] })).uploaded, 1);
  assert.deepEqual(await page.eval('(async()=>{const file=document.querySelector("#upload").files[0];return {name:file.name,content:await file.text()}})()'), { name: fileName, content: fileContent });
  // The worker announces when its script has loaded, before either capture request is sent.
  assert.equal(await page.eval(`new Promise((resolve,reject)=>{const w=new Worker('/worker.js');globalThis.__e2eWorker=w;const timer=setTimeout(()=>reject(Error('Worker startup timed out')),3000);w.onmessage=e=>{if(e.data.ready){clearTimeout(timer);resolve(true)}};w.onerror=e=>{clearTimeout(timer);reject(Error(e.message))}})`), true);
  await worker.eval(`globalThis.__e2eCaptureAttached=false;chrome.debugger.onEvent.addListener((source,method)=>{if(source.tabId===${tab.id}&&method==='Target.attachedToTarget')globalThis.__e2eCaptureAttached=true})`);
  const cdpCapture = command('network_cdp', { tabId: tab.id, durationMs: 3500 });
  // Auto-attach is the last setup command in networkCdp, so its worker attach event
  // confirms that the capture listener and the main Network domain are ready.
  let captureReady = false;
  for (let i = 0; i < 40; i++) {
    captureReady = await worker.eval('globalThis.__e2eCaptureAttached');
    if (captureReady) break;
    await new Promise(r => setTimeout(r, 50));
  }
  assert.ok(captureReady, 'CDP capture attached to the fixture worker');
  const networkResult = await page.eval(`Promise.all([new Promise((resolve,reject)=>{const w=globalThis.__e2eWorker;const timer=setTimeout(()=>reject(Error('Worker response timed out')),3000);w.onmessage=e=>{clearTimeout(timer);e.data.error?reject(Error(e.data.error)):resolve(e.data.body)};w.postMessage('fetch')}),fetch('/data').then(r=>r.text())])`);
  assert.ok(networkResult[0].includes('dedicated-worker'));
  assert.ok(networkResult[1].includes('logged-in-page'));
  const cdpResult = await cdpCapture;
  const pageCapture = cdpResult.captures.find(r => new URL(r.url).pathname === '/data');
  const workerCapture = cdpResult.captures.find(r => new URL(r.url).pathname === '/worker-data');
  assert.ok(pageCapture, `CDP page fetch missing: ${JSON.stringify(cdpResult.captures)}`);
  assert.ok(workerCapture, `CDP worker fetch missing: ${JSON.stringify(cdpResult.captures)}`);
  assert.ok((await command('network_capture_get', { tabId: tab.id, captureId: pageCapture.id })).body.includes('logged-in-page'));
  assert.ok((await command('network_capture_get', { tabId: tab.id, captureId: workerCapture.id })).body.includes('dedicated-worker'));
  const armed = await command('network_sniff', { tabId: tab.id, clickOpen: false, durationMs: 5000 }); assert.ok(armed.sessionId);
  await command('click', { tabId: tab.id, selector: '#go' });
  assert.equal(await page.eval('document.querySelector("#title").textContent'), 'Clicked');
  await new Promise(r => setTimeout(r, 300));
  const index = await command('network_capture_list', { tabId: tab.id, sessionId: armed.sessionId }); assert.ok(index.some(r => r.url.endsWith('/data')));
  const captured = await command('network_capture_get', { tabId: tab.id, captureId: index.find(r => r.url.endsWith('/data')).id }); assert.ok(captured.body.includes('logged-in-page'));
  const shot = await command('screenshot', { tabId: tab.id }); assert.ok(shot.image.data.length > 1000);
  await worker.eval(`chrome.tabs.update(${tab.id},{active:true})`);
  await worker.eval(`chrome.tabs.sendMessage(${tab.id},{type:'BAP_START_PICKER'})`);
  await new Promise(r => setTimeout(r, 500));
  assert.equal(await page.eval('!!document.querySelector("#bap-root-host") && document.querySelector("#bap-root-host").shadowRoot === null'), true);
  const rect = await page.eval('(()=>{const r=document.querySelector("#para").getBoundingClientRect();return {x:r.x+10,y:r.y+10}})()');
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...rect });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...rect, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...rect, button: 'left', clickCount: 1 });
  // Inspect the closed shadow through CDP, as DevTools does.
  await page.send('DOM.enable');
  const { nodes } = await page.send('DOM.getFlattenedDocument', { depth: -1, pierce: true });
  const scriptText = nodes.find(n => n.nodeType === 3 && n.nodeValue === 'Both'); assert.ok(scriptText);
  const button = nodes.find(n => n.nodeId === scriptText.parentId);
  const { object } = await page.send('DOM.resolveNode', { nodeId: button.nodeId });
  const overlay = async (body, ...args) => {
    const result = await page.send('Runtime.callFunctionOn', {
      objectId: object.objectId, functionDeclaration: `function(...args){const root=this.getRootNode();${body}}`,
      arguments: args.map(value => ({ value })), returnByValue: true,
    });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const arrow = async (focus, key) => overlay(`const el=root.querySelector(args[0]) || document.querySelector(args[0]);el.focus();
    const event=new KeyboardEvent('keydown',{key:args[1],bubbles:true,composed:true,cancelable:true});el.dispatchEvent(event);
    return [event.defaultPrevented,root.querySelector('#element').textContent.split(' · ')[0]];`, focus, key);
  assert.equal(await page.eval(`(()=>{const a=document.createElement('a');a.href='#leave';document.body.append(a);
    a.click();a.remove();return location.hash})()`), '');
  assert.deepEqual(await arrow('textarea', 'ArrowLeft'), [true, 'input#upload']);
  assert.deepEqual(await arrow('textarea', 'ArrowRight'), [true, 'p#para']);
  assert.deepEqual(await arrow('textarea', 'ArrowUp'), [true, 'body']);
  assert.deepEqual(await arrow('textarea', 'ArrowDown'), [true, 'h1#title']);
  await overlay(`root.querySelector('textarea').value='Keep draft';`);
  assert.deepEqual(await arrow('textarea', 'ArrowRight'), [false, 'h1#title']);
  assert.deepEqual(await arrow('#name', 'ArrowRight'), [false, 'h1#title']);
  assert.deepEqual(await arrow('#target', 'ArrowDown'), [false, 'h1#title']);
  assert.deepEqual(await arrow('#connect', 'ArrowRight'), [true, 'input#name']);
  await overlay(`root.querySelector('#reset').click();document.querySelector('#para').click();root.querySelector('#connect').click();`);
  const waitStatus = async text => {
    for (let i = 0; i < 80; i++) {
      if (await overlay(`return root.querySelector('#status').textContent.includes(args[0])`, text)) return;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail(`Picker status: ${await overlay(`return root.querySelector('#status').textContent`)}`);
  };
  await waitStatus('已连接');
  const persistPick = host.persistPick;
  host.persistPick = async () => { throw Error('Fixture delivery failure'); };
  await overlay(`root.querySelector('#send button').click()`);
  await waitStatus('Fixture delivery failure');
  host.persistPick = persistPick;
  assert.equal(await overlay(`return root.querySelector('textarea').value`), 'Keep draft');
  assert.equal(await overlay(`return root.querySelector('#send button').disabled`), false);
  const { model } = await page.send('DOM.getBoxModel', { nodeId: button.nodeId });
  const x = (model.border[0] + model.border[2]) / 2, y = (model.border[1] + model.border[5]) / 2;
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  for (let i = 0; i < 50 && !injections.length; i++) await new Promise(r => setTimeout(r, 100));
  assert.equal(injections.length, 1); assert.equal(injections[0].batch[0].element.id, 'para');
  assert.ok(injections[0].batch[0].screenshotPath); assert.equal(readFileSync(injections[0].batch[0].screenshotPath).subarray(0,8).toString('hex'), '89504e470d0a1a0a');
  await waitStatus('已排队');
  assert.equal(await overlay(`return root.querySelector('#status').textContent.includes(root.querySelector('select').selectedOptions[0].textContent)`), true);
  assert.equal(await overlay(`return this.disabled`), true);
  assert.equal(injections[0].batch[0].comment, 'Keep draft');
  assert.ok((await overlay(`return root.querySelector('#status').textContent`)).includes(injections[0].batch[0].id));
  await worker.eval(`chrome.tabs.ungroup(${tab.id})`);
  assert.ok((await command('dom', { tabId: tab.id })).url.startsWith(url));
  await assert.rejects(command('click', { tabId: tab.id, selector: '#go' }), /pi group/);
  secondHost = await new BrowserHost({ session: () => ({ id: 'ses_fsd', title: 'Helper #1234abcd' }) }, { stateDir, instanceId: 'pid-e2e-second', discoveryPort }).start();
  await worker.eval("chrome.storage.sync.set({agentControl:'FSD'})");
  await new Promise(r => setTimeout(r, 1000));
  const ping = await secondHost.channel.enqueue('ping', {}, { sessionId: 'ses_fsd', intent: 'Verify FSD second instance', timeoutMs: 10000 });
  assert.equal(ping.ok, true);
  console.log('Real browser MV3 smoke passed: AP/FSD multi-instance polling, input, native select, filesJson upload, page/worker CDP response bodies, click, MAIN-world capture, screenshot, closed-shadow Both picker, cropped PNG injection, and background tab group restrictions.');

} finally {
  // Ask the actual browser to exit; on Windows its launcher may already have
  // exited while the profile is still held by another process.
  if (page) await Promise.race([page.send('Browser.close').catch(() => {}), new Promise(r => setTimeout(r, 1500))]);
  worker?.close(); page?.close(); if (browser) {
    if (process.platform === 'win32' && browser.pid) {
      spawnSync(join(process.env.SystemRoot || 'C:/Windows', 'System32/taskkill.exe'), ['/PID', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
    } else browser.kill('SIGTERM');
    if (browser.exitCode === null) await Promise.race([once(browser, 'exit'), new Promise(r => setTimeout(r, 2000))]);
    if (browser.exitCode === null) browser.kill('SIGKILL');
  }
  await secondHost?.close(); await host?.close(); fixture.closeAllConnections(); await new Promise(r => fixture.close(r));
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); rmSync(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
