(() => {
  if (window.__BAP_REV__ === '0.25.0') return;
  window.__BAP_REV__ = '0.25.0';
  let closePicker;
  const send = async message => { const result = await chrome.runtime.sendMessage(message); if (!result.ok) throw new Error(result.error); return result.value; };
  // Content scripts are classic scripts, so this mirrors drive-mode friendlyError.
  function friendly(message = '') {
    const text = String(message);
    if (/discovery unavailable|failed to fetch|networkerror|load failed|fetch failed/i.test(text)) return '未连接到本地 Pi，请确认 Pi 已启动';
    if (/no live pi target|unknown message|pi 未响应/i.test(text)) return '没有可用的 Pi 会话';
    if (/pairing failed/i.test(text)) return 'Pi 会话配对失败，请重试';
    if (/pi request failed|pi 未确认排队/i.test(text)) return 'Pi 未接收本次请求';
    return text;
  }
  window.addEventListener('message', event => { if (event.source === window && event.origin === location.origin && event.data?.source === 'BAP_CAPTURE') void chrome.runtime.sendMessage({ type: 'BAP_CAPTURE', sessionId: event.data.sessionId, data: event.data.data }).catch(() => {}); });
  function cssPath(el) {
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = []; while (el?.nodeType === 1 && parts.length < 8) {
      let part = el.tagName.toLowerCase(); const siblings = [...(el.parentElement?.children || [])].filter(e => e.tagName === el.tagName);
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(el) + 1})`; parts.unshift(part); el = el.parentElement;
    } return parts.join(' > ');
  }
  function describe(el, maxChars) {
    const r = el.getBoundingClientRect(), path = cssPath(el);
    return { tag: el.tagName.toLowerCase(), id: el.id, class: typeof el.className === 'string' ? el.className : '', text: (el.innerText || el.textContent || '').slice(0, 12000), cssPath: path,
      jsPath: `document.querySelector(${JSON.stringify(path)})`, xpath: '//' + el.tagName.toLowerCase() + (el.id ? `[@id=${JSON.stringify(el.id)}]` : ''), rect: { x: r.x, y: r.y, width: r.width, height: r.height }, outerHTML: el.outerHTML.slice(0, maxChars) };
  }
  async function translate(el, targetId) {
    let paragraphs = [...el.querySelectorAll('p,h1,h2,h3,li')].filter(p => !p.querySelector('p,li')).filter(p => p.textContent.trim());
    if (!paragraphs.length) paragraphs = [el];
    paragraphs = paragraphs.slice(0, 100);
    const result = await send({ type: 'BAP_TRANSLATE', targetId, paragraphs: paragraphs.map(p => p.innerText || p.textContent) });
    const translations = result.translations;
    if (!Array.isArray(translations) || translations.length !== paragraphs.length) throw new Error('Translation count mismatch');
    for (let i = 0; i < paragraphs.length; i++) {
      const container = document.createElement('div'); container.setAttribute('data-bap-translation', '');
      const root = container.attachShadow({ mode: 'closed' }); const box = document.createElement('div');
      box.style.cssText = 'position:relative;padding:12px 30px 12px 12px;margin:6px 0;border-left:3px solid #3693ab;background:#edf6f8;color:#17353f;font:15px/1.7 system-ui;white-space:pre-wrap';
      box.textContent = translations[i]; const remove = document.createElement('button'); remove.textContent = '×'; remove.style.cssText = 'position:absolute;right:8px;top:4px;border:0;background:transparent;cursor:pointer;color:#456;font-size:20px'; remove.onclick = () => container.remove(); box.append(remove); root.append(box); paragraphs[i].after(container);
    }
  }
  function make(tag, attrs = {}, text = '') {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    el.textContent = text;
    return el;
  }

  function start() {
    if (closePicker) { closePicker(); return; }
    const host = make('div', { id: 'bap-root-host' });
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    const shadow = host.attachShadow({ mode: 'closed' });
    const style = make('style', {}, `
      *{box-sizing:border-box} [hidden]{display:none!important}
      .panel{color-scheme:light dark;--surface:#fff;--field:#f2f6f5;--ink:#152c29;--muted:#51645f;--line:#bdcdc8;--accent:#006d60;--on-accent:#fff;--error:#a12924;
        position:fixed;right:12px;bottom:12px;width:min(360px,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;padding:16px;border:1px solid var(--line);border-radius:12px;background:var(--surface);color:var(--ink);box-shadow:0 6px 28px #001c1838;font:13px/1.45 system-ui,sans-serif;pointer-events:auto}
      @media(prefers-color-scheme:dark){.panel{--surface:#162421;--field:#21332f;--ink:#edf5f2;--muted:#b1c6bf;--line:#506760;--accent:#80decb;--on-accent:#10372f;--error:#ffb2aa}}
      header,.row,.actions{display:flex;align-items:center;gap:6px}header{justify-content:space-between}.row button{margin-left:auto}h2{margin:0;font-size:17px}label,.caption{display:block;font-weight:600;margin:12px 0 4px}
      #element,#status,.hint{overflow-wrap:anywhere;color:var(--muted)}#element{font:12px/1.5 ui-monospace,monospace;color:var(--ink)}
      select,textarea,button{font:inherit;color:var(--ink);border:1px solid var(--line);border-radius:6px;padding:6px 9px;background:var(--surface)}
      textarea,select{background:var(--field);width:100%;min-width:0}textarea{display:block;height:58px;resize:vertical}button{cursor:pointer;white-space:nowrap}button:disabled,select:disabled{opacity:.55;cursor:default}
      :focus-visible{outline:2px solid var(--accent);outline-offset:2px}.actions{flex-wrap:wrap;margin-top:10px}.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
      #status{border-top:1px solid var(--line);padding-top:9px;margin-top:10px}#status.error{color:var(--error)}.outline{position:fixed;pointer-events:none;border:2px solid #009e89;background:#00ad931a;box-shadow:0 0 0 1px #fffc}
    `);
    const outline = make('div', { class: 'outline', hidden: '' });
    const panel = make('section', { class: 'panel', 'aria-label': 'pi-browser-taker' });
    const header = make('header');
    header.append(make('h2', {}, 'pi-browser-taker'), make('button', {id:'close', 'aria-label':'关闭'}, '×'));
    const selection = make('div', {class:'row'});
    selection.append(make('span', {class:'caption'}, '页面元素'), make('button', {id:'reset'}, '重新选择'));
    const connection = make('div', {class:'row'});
    connection.append(make('select', {id:'target'}), make('button', {id:'connect'}, '重新连接'));
    panel.append(header, selection, make('div', {id:'element'}), make('div', {class:'hint'}, '点击锁定 · ↑ 父级 ↓ 子级 ← 上一个 → 下一个'),
      make('label', {for:'target'}, 'Pi 会话'), connection, make('label', {for:'comment'}, '评论'),
      make('textarea', {id:'comment', placeholder:'希望 Pi 看什么或修改什么？'}), make('div', {class:'actions', id:'send'}),
      make('div', {class:'actions', id:'tools'}), make('div', {id:'status', role:'status'}));
    shadow.append(style, outline, panel);
    document.documentElement.append(host);
    const byId = id => shadow.getElementById(id);
    const targets = byId('target'), comment = byId('comment'), status = byId('status');
    let selected, hovered, settings, busy = false, connecting = false, preferredTarget = '';
    const sent = new Set();
    const buttons = new Map();
    for (const [mode, label] of Object.entries({ script:'Script', screenshot:'Screenshot', both:'Both', translate:'Translate', save:'Save' })) {
      const button = make('button', { class: mode === 'both' ? 'primary' : '' }, label);
      byId(['translate','save'].includes(mode) ? 'tools' : 'send').append(button);
      button.onclick = () => void act(mode);
      buttons.set(mode, button);
    }
    const listeners = new AbortController();
    const capture = { capture:true, signal:listeners.signal };
    closePicker = () => { if (busy) return; listeners.abort(); host.remove(); closePicker = null; };
    byId('close').onclick = closePicker;
    function message(text, error = false) { status.textContent = text; status.classList.toggle('error', error); }
    function update() {
      for (const [mode, button] of buttons) button.disabled = busy || !selected || sent.has(mode) || (mode !== 'save' && (connecting || !targets.value));
      targets.disabled = busy || connecting || !targets.options.length;
      byId('connect').disabled = busy || connecting;
      byId('reset').disabled = busy || !selected;
      byId('close').disabled = busy;
      comment.readOnly = busy;
    }
    function highlight() {
      const el = selected || hovered;
      outline.hidden = !el?.isConnected;
      if (outline.hidden) { byId('element').textContent = el ? '元素已移除，请重新选择' : '悬停查看元素'; return; }
      const r = el.getBoundingClientRect();
      Object.assign(outline.style, { left:`${r.x}px`, top:`${r.y}px`, width:`${r.width}px`, height:`${r.height}px` });
      byId('element').textContent = `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} · ${Math.round(r.width)} × ${Math.round(r.height)}`;
    }
    function select(el) { selected = el; hovered = null; sent.clear(); highlight(); update(); }
    byId('reset').onclick = () => { select(null); message('请选择页面元素'); };
    comment.oninput = () => { sent.clear(); update(); };
    targets.onchange = () => { preferredTarget = targets.value; sent.clear(); update(); };
    document.addEventListener('mousemove', event => {
      if (selected || event.composedPath().includes(host)) return;
      hovered = event.composedPath().find(node => node instanceof Element); highlight();
    }, capture);
    document.addEventListener('click', event => {
      if (event.composedPath().includes(host)) return;
      const el = event.composedPath().find(node => node instanceof Element);
      if (!el) return;
      if (selected && (el.isContentEditable || el.closest('textarea,select') ||
        (el.matches('input') && ['text','search','url','tel','password','email','number'].includes(el.type)))) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (!selected) select(el);
    }, capture);
    const neighbors = { ArrowUp:'parentElement', ArrowDown:'firstElementChild', ArrowLeft:'previousElementSibling', ArrowRight:'nextElementSibling' };
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') { closePicker(); return; }
      if (!selected || busy || !Object.hasOwn(neighbors, event.key) || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const focus = shadow.activeElement || event.composedPath()[0];
      if (focus instanceof Element) {
        if (focus.closest('select,[role="combobox"],[role="listbox"]')) return;
        if (focus.matches('input,textarea') && (focus.value.length || (focus.matches('input') && !['text','search','url','tel','password','email'].includes(focus.type)))) return;
        if (focus.isContentEditable && focus.textContent.length) return;
        if (focus.closest('[role="textbox"]')?.textContent.length) return;
      }
      event.preventDefault(); event.stopImmediatePropagation();
      const el = selected[neighbors[event.key]];
      if (el && el !== host) { select(el); el.scrollIntoView({block:'nearest',inline:'nearest'}); highlight(); }
    }, capture);
    window.addEventListener('scroll', highlight, capture); window.addEventListener('resize', highlight, capture);
    async function connect() {
      if (connecting || busy) return;
      connecting = true; update(); message('连接 Pi 中…');
      try {
        const state = await send({ type:'BAP_STATE' });
        settings = state.settings;
        targets.replaceChildren(...state.instances.map(item => make('option', {value:item.id}, item.displayName)));
        targets.value = state.instances.some(item => item.id === preferredTarget) ? preferredTarget : state.lockedId || state.instances[0]?.id || '';
        if (preferredTarget !== targets.value) sent.clear();
        preferredTarget = targets.value;
        message(targets.value ? '已连接 Pi' : '未找到会话，请启动 Pi 后重新连接');
      } catch (error) { targets.replaceChildren(); message(`连接失败：${friendly(error.message)}。可点「重新连接」重试`, true); }
      finally { connecting = false; update(); }
    }
    byId('connect').onclick = connect;
    async function screenshot() {
      host.style.visibility = 'hidden';
      try {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const {x,y,width,height} = selected.getBoundingClientRect();
        return (await send({type:'BAP_SCREENSHOT', crop:{x,y,width,height,viewportWidth:innerWidth}})).dataUrl;
      } finally { host.style.visibility = ''; }
    }
    async function act(mode) {
      if (buttons.get(mode).disabled || busy) return;
      if (!selected?.isConnected) { highlight(); return; }
      busy = true; update(); message('处理中…');
      try {
        if (mode === 'translate') { await translate(selected, targets.value); message('译文已插入'); return; }
        const image = mode === 'script' ? null : await screenshot();
        if (mode === 'save') {
          const link = make('a', {href:image, download:'browser-element.png'}); shadow.append(link); link.click(); link.remove(); message('已开始下载图片'); return;
        }
        const element = describe(selected, settings.truncateHtmlChars);
        if (mode === 'screenshot') delete element.outerHTML;
        const payload = { mode, comment:comment.value, page:{url:location.href,title:document.title,origin:location.origin}, element };
        if (image) payload.screenshot = image.split(',')[1];
        const receipt = await send({type:'BAP_PICK', targetId:targets.value, payload});
        if (receipt?.status !== 'queued' || !receipt.id) throw new Error('Pi 未确认排队');
        sent.add(mode); message(`${targets.selectedOptions[0].textContent} 已排队 · ${receipt.id}`);
      } catch (error) { message(`${friendly(error.message)} · 可重试`, true); }
      finally { busy = false; update(); }
    }
    highlight(); void connect();
  }
  chrome.runtime.onMessage.addListener(message => { if (message.type === 'BAP_START_PICKER') void start(); });
})();
