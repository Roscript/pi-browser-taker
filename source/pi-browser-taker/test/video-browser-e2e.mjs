import { strict as assert } from 'node:assert';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Standalone real Edge DOM test. Uses a disposable profile and CDP-fulfilled X
// document; no external X request, extension installation or user profile access.
class CDP {
  constructor(url) {
    this.socket = new WebSocket(url); this.id = 0; this.pending = new Map();
    this.socket.addEventListener('message', event => {
      const data = JSON.parse(event.data);
      if (data.method === 'Fetch.requestPaused') {
        void this.send('Fetch.fulfillRequest', { requestId: data.params.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }], body: Buffer.from('<!doctype html><title>Video fixture</title><main></main>').toString('base64') });
      }
      const p = this.pending.get(data.id); if (!p) return;
      this.pending.delete(data.id); data.error ? p.reject(Error(data.error.message)) : p.resolve(data.result);
    });
  }
  async ready() { await new Promise((resolve, reject) => { this.socket.addEventListener('open', resolve, { once: true }); this.socket.addEventListener('error', reject, { once: true }); }); return this; }
  send(method, params = {}) { return new Promise((resolve, reject) => { const id = ++this.id; this.pending.set(id, { resolve, reject }); this.socket.send(JSON.stringify({ id, method, params })); }); }
  async eval(expression) { const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; }
}
const pause = ms => new Promise(r => setTimeout(r, ms));
const profile = mkdtempSync(join(tmpdir(), 'bap-video-edge-'));
const browserPath = process.env.BAP_TEST_BROWSER || (process.platform === 'win32' ? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' : process.platform === 'linux' ? '/usr/bin/microsoft-edge-stable' : '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
const live = process.env.BAP_VIDEO_LIVE === '1';
const extensionPath = join(profile, 'extension');
if (live) {
  mkdirSync(extensionPath);
  for (const file of ['video-download.js', 'drive-mode.js']) copyFileSync(new URL(`../extension/${file}`, import.meta.url), join(extensionPath, file));
  writeFileSync(join(extensionPath, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Isolated video download test', version: '1.0', permissions: ['downloads', 'storage', 'tabs', 'scripting'], host_permissions: ['https://x.com/*', 'https://cdn.syndication.twimg.com/*', 'https://video.twimg.com/*'], background: { service_worker: 'background.js', type: 'module' } }));
  writeFileSync(join(extensionPath, 'background.js'), "import { downloadTweetVideo } from './video-download.js'; globalThis.downloadTweetVideo = downloadTweetVideo;");
}
const browser = spawn(browserPath, [...(live ? [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`] : []), '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
let page;
const deadline = setTimeout(() => { console.error('Video Edge test exceeded 55 seconds'); browser.kill(); process.exitCode = 1; page?.socket.close(); }, 55000);
try {
  let port;
  for (let i = 0; i < 100; i++) { try { port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); break; } catch {} await pause(100); }
  assert.ok(port, 'Edge CDP started');
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  page = await new CDP(targets.find(t => t.type === 'page').webSocketDebuggerUrl).ready();
  await page.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  await page.send('Page.navigate', { url: 'https://x.com/home' });
  for (let i = 0; i < 50; i++) { if (await page.eval('location.hostname === "x.com" && !!document.querySelector("main")')) break; await pause(50); }
  await page.eval(`globalThis.messages=[];globalThis.storageListeners=[];globalThis.origins='x.com';globalThis.fail=false;globalThis.chrome={storage:{sync:{get:async()=>({allowedOrigins:origins})},onChanged:{addListener:f=>storageListeners.push(f)}},runtime:{sendMessage:async m=>{if(m.type==='BAP_VIDEO_DOWNLOAD_STATUS')return {ok:true,value:{state:'complete'}};messages.push(m);return fail?{ok:false,error:'Fixture error'}:{ok:true,value:{downloadId:42}}}}};
    globalThis.fixture=id=>'<article><a role="link" href="/fixture/status/'+id+'"><time>Now</time></a><div data-testid="videoPlayer"><video></video></div><div role="group"><div><button data-testid="bookmark" aria-label="Bookmark">Bookmark</button></div><div><button aria-label="Share post">Share</button></div></div></article>';
    document.querySelector('main').innerHTML=fixture('123');`);
  const source = readFileSync(new URL('../extension/video-button.js', import.meta.url), 'utf8');
  await page.eval(source); await pause(350);
  const position = () => page.eval(`(()=>{const b=document.querySelector('[data-testid="bap-video-download"]');return !!b && b.previousElementSibling.querySelector('[data-testid="bookmark"]')!==null && b.nextElementSibling.querySelector('[aria-label="Share post"]')!==null})()`);
  assert.ok(await position(), 'button between bookmark and share');
  await page.eval(source);
  await page.eval(`for(let i=0;i<30;i++){document.querySelector('article').append(document.createElement('span'))}`);
  await pause(300);
  assert.equal(await page.eval('document.querySelectorAll(\'[data-testid="bap-video-download"]\').length'), 1, 'idempotent reinjection and mutations');
  await page.eval(`document.querySelector('[data-testid="bap-video-download"]').click()`); await pause(2200);
  assert.deepEqual(await page.eval('messages'), [{ type: 'BAP_VIDEO_DOWNLOAD', tweetId: '123' }]);
  assert.equal(await page.eval(`document.querySelector('[data-testid="bap-video-download"]').dataset.state`), 'success');
  await page.eval(`history.pushState({},'', '/fixture/status/456');document.querySelector('main').innerHTML=fixture('456')`); await pause(300);
  assert.ok(await position(), 'SPA replacement inserts button');
  await page.eval(`fail=true;document.querySelector('[data-testid="bap-video-download"]').click()`); await pause(80);
  assert.equal(await page.eval('messages.at(-1).tweetId'), '456');
  assert.equal(await page.eval(`document.querySelector('[data-testid="bap-video-download"]').dataset.state`), 'error');
  await page.eval(`origins='';storageListeners.forEach(f=>f({allowedOrigins:{}},'sync'))`); await pause(250);
  assert.equal(await page.eval('document.querySelectorAll(\'[data-testid="bap-video-download"]\').length'), 0, 'allowlist removal removes UI');
  // Run the actual background handler implementation in Edge with explicit API
  // stubs, verifying permissions and source choice without starting a download.
  const mode = readFileSync(new URL('../extension/drive-mode.js', import.meta.url), 'utf8').replaceAll('export ', '');
  const download = readFileSync(new URL('../extension/video-download.js', import.meta.url), 'utf8').replace(/^import .*;\r?\n/, '').replaceAll('export ', '');
  const result = await page.eval(`(async()=>{${mode}\n${download}\n
    const calls=[];const sender={tab:{id:1,url:'https://x.com/home'},url:'https://x.com/home',frameId:0};
    const api={tabs:{get:async()=>sender.tab},storage:{sync:{get:async()=>({allowedOrigins:'x.com'})},session:{set:async()=>{}}},downloads:{download:async o=>{calls.push(o);return 19}},scripting:{executeScript:async()=>{throw Error('API should win')}}};
    const fetcher=async()=>({ok:true,json:async()=>({id_str:'456',mediaDetails:[{video_info:{variants:[{content_type:'video/mp4',bitrate:1,url:'https://video.twimg.com/low.mp4'},{content_type:'video/mp4',bitrate:2176000,url:'https://video.twimg.com/high.mp4'}]}}]})});
    let denied=false;try{await downloadTweetVideo({tweetId:'456'},sender,{allowedOrigins:''},api,fetcher)}catch{denied=true}
    const value=await downloadTweetVideo({tweetId:'456'},sender,{allowedOrigins:'x.com',agentControl:'OFF'},api,fetcher);
    return {denied,value,calls};})()`);
  assert.deepEqual(result, { denied: true, value: { downloadId: 19 }, calls: [{ url: 'https://video.twimg.com/high.mp4', filename: 'x-456.mp4', conflictAction: 'uniquify' }] });
  const stitch = readFileSync(new URL('../extension/photo-stitch.js', import.meta.url), 'utf8').replace(/^import .*;\r?\n/, '').replaceAll('export ', '');
  const photoButton = readFileSync(new URL('../extension/photo-button.js', import.meta.url), 'utf8');
  await page.eval(`(()=>{${mode}
${stitch}

    origins='x.com';
    const sender={tab:{id:1,url:'https://x.com/home'},url:'https://x.com/home',frameId:0};
    const fetchImage=async address=>{
      const index=Number(new URL(address).pathname.split('Fixture')[1]);
      const canvas=new OffscreenCanvas(16,8);
      const ctx=canvas.getContext('2d');ctx.fillStyle='rgb('+(index*25)+',0,0)';ctx.fillRect(0,0,16,8);
      return new Response(await canvas.convertToBlob({type:'image/png'}),{headers:{'content-type':'image/png'}});
    };
    globalThis.stitchFixture=message=>stitchTweetPhotos(message,sender,{allowedOrigins:origins},fetchImage);
    chrome.runtime.sendMessage=async message=>{messages.push(message);return {ok:true,value:await stitchFixture(message)}};
    const photo=(index,id='555')=>'<a href="/fixture/status/'+id+'/photo/'+index+'"><div data-testid="tweetPhoto"><img src="https://pbs.twimg.com/media/Fixture'+index+'?format=png&name=small"></div></a>';
    document.querySelector('main').innerHTML='<article><a href="/fixture/status/555"><time>Now</time></a><nav>'+[8,1,2,3,4,5,6,7].map(index=>photo(index)).join('')+'</nav><div data-testid="quoteTweet">'+photo(9,'666')+'</div><div role="group"><button aria-label="Share post">Share</button></div></article>';
    globalThis.decodeFixture=async blob=>{const bitmap=await createImageBitmap(blob);const canvas=new OffscreenCanvas(bitmap.width,bitmap.height);const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0);return {width:bitmap.width,height:bitmap.height,colors:Array.from({length:8},(_,i)=>ctx.getImageData(0,i*8,1,1).data[0])}};
  })()`);
  await page.eval(photoButton);
  await pause(250);
  assert.equal(await page.eval(`document.querySelectorAll('[data-testid="bap-photo-stitch"]').length`), 1);
  const permission = { origin: 'https://x.com', setting: 'granted' };
  await page.send('Browser.setPermission', { ...permission, permission: { name: 'clipboard-read' } });
  await page.send('Browser.setPermission', { ...permission, permission: { name: 'clipboard-write' } });
  await page.send('Page.bringToFront');
  await page.eval(`document.querySelector('[data-testid="bap-photo-stitch"] > button').click()`);
  await page.send('Runtime.evaluate', { expression: `document.querySelector('[data-testid="bap-photo-stitch"] [popover] button:nth-child(2)').click()`, userGesture: true });
  for (let i=0; i<30 && !await page.eval(`document.querySelector('[data-testid="bap-photo-stitch"] [role="status"]').textContent === '长图已复制'`); i++) await pause(100);
  assert.equal(await page.eval(`document.querySelector('[data-testid="bap-photo-stitch"] [role="status"]').textContent`), '长图已复制');
  const copiedImage = await page.eval(`(async()=>decodeFixture(await (await navigator.clipboard.read())[0].getType('image/png')))()`);
  assert.deepEqual(copiedImage, { width:16,height:64,colors:[25,50,75,100,125,150,175,200] });
  const photoDownloadPath = join(profile, 'photo-downloads'); mkdirSync(photoDownloadPath);
  await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: photoDownloadPath });
  await page.send('Runtime.evaluate', { expression: `document.querySelector('[data-testid="bap-photo-stitch"] [popover] button').click()`, userGesture: true });
  let savedFile;
  for (let i=0; i<30 && !savedFile; i++) { try { savedFile=readFileSync(join(photoDownloadPath,'x-555-long.png')); } catch { await pause(100); } }
  assert.equal(savedFile?.subarray(0,8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(await page.eval(`messages.filter(m=>m.type==='BAP_PHOTO_STITCH').length`), 1, 'copy and download reuse identical PNG');
  await page.eval(`origins='';storageListeners.forEach(f=>f({allowedOrigins:{}},'sync'))`);
  await pause(250);
  assert.equal(await page.eval(`document.querySelectorAll('[data-testid="bap-photo-stitch"]').length`), 0);
  console.log('Real Edge photo test passed: eight photos in numbered order, actual PNG clipboard write, PNG download and permission removal.');
  if (live) {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const target = list.find(t => t.type === 'service_worker' && t.url.endsWith('/background.js'));
    assert.ok(target, 'isolated download extension worker loaded');
    const worker = await new CDP(target.webSocketDebuggerUrl).ready();
    try {
      const downloadPath = join(profile, 'downloads'); mkdirSync(downloadPath);
      await page.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath });
      const outcome = await worker.eval(`(async()=>{
        await chrome.storage.sync.set({allowedOrigins:'https://x.com'});
        const tab=(await chrome.tabs.query({})).find(t=>t.url.startsWith('https://x.com/'));
        const started=await downloadTweetVideo({tweetId:'2114323418850214177'}, {tab,url:tab.url,frameId:0}, {allowedOrigins:'https://x.com'});
        const until=Date.now()+45000;
        while(Date.now()<until){const [item]=await chrome.downloads.search({id:started.downloadId});if(item?.state==='complete'||item?.state==='interrupted')return {state:item.state,error:item.error,bytes:item.fileSize,url:item.url};await new Promise(r=>setTimeout(r,250));}
        return {state:'timeout'};
      })()`);
      console.log('Live Edge download:', JSON.stringify(outcome));
      assert.equal(outcome.state, 'complete', 'real API and default Chrome Downloads must complete');
      assert.ok(outcome.bytes > 0, 'downloaded file has content');
    } finally { worker.socket.close(); }
  }
  console.log('Real Edge video test passed: placement, idempotence, SPA, click messages, success/error, allowlist removal, background permission and highest bitrate.');
} finally {
  clearTimeout(deadline); page?.socket.close();
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
  else browser.kill('SIGKILL');
  for (let i = 0; i < 10; i++) { try { rmSync(profile, { recursive: true, force: true }); break; } catch { await pause(100); } }
}
