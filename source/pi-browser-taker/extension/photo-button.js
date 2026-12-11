(() => {
  if (location.protocol !== 'https:' || !/^(?:www\.|mobile\.)?(?:x\.com|twitter\.com)$/.test(location.hostname)) return;
  let allowed = false;
  let scanTimer;
  const marker = '[data-testid="bap-photo-stitch"]';
  const own = (article, node) => node.closest('article') === article && !node.closest('[data-testid="quoteTweet"], div[role="link"]');

  function photoSource(container) {
    for (const image of container.querySelectorAll('img, [style*="pbs.twimg.com/media/"]')) {
      const source = image.getAttribute('src') || image.style.backgroundImage.match(/url\(["']?(https:\/\/pbs\.twimg\.com\/media\/[^"')]+)["']?\)/)?.[1];
      if (source?.startsWith('https://pbs.twimg.com/media/')) return source;
    }
  }

  function postPhotos(article) {
    const links = [...article.querySelectorAll('a[href*="/status/"]')].filter(link => own(article, link));
    const permalink = links.find(link => link.querySelector('time'));
    const id = permalink?.pathname.match(/\/status\/(\d+)(?:\/|$)/)?.[1];
    if (!id) return;
    const slots = new Map();
    for (const link of links) {
      const photo = link.pathname.match(/\/status\/(\d+)\/photo\/(\d+)\/?$/);
      if (photo?.[1] !== id || link.origin !== location.origin) continue;
      const index = Number(photo[2]);
      const source = photoSource(link);
      if (source || !slots.has(index)) slots.set(index, source);
    }
    // Some grid layouts expose media containers without numbered photo links.
    if (!slots.size) {
      const containers = [...article.querySelectorAll('[data-testid="tweetPhoto"]')].filter(node => own(article, node));
      for (const [index, container] of containers.entries()) slots.set(index + 1, photoSource(container));
    }
    if (slots.size < 2 || slots.size > 20) return;
    const images = Array.from({ length: slots.size }, (_, i) => slots.get(i + 1));
    if (images.every(Boolean)) return { id, images };
  }

  function button(text) {
    const control = document.createElement('button');
    control.type = 'button';
    control.textContent = text;
    return control;
  }

  function makeControls(article, id) {
    const holder = document.createElement('div');
    holder.dataset.testid = 'bap-photo-stitch';
    holder.dataset.tweetId = id;
    holder.style.cssText = 'display:flex;align-items:center;flex-shrink:0';
    const toggle = button('拼长图');
    toggle.style.cssText = 'padding:5px 6px;border:0;border-radius:12px;background:transparent;color:inherit;font-size:12px;white-space:nowrap;cursor:pointer';
    const panel = document.createElement('div');
    panel.popover = 'auto';
    panel.setAttribute('role', 'group');
    panel.setAttribute('aria-label', '长图导出');
    toggle.setAttribute('aria-expanded', 'false');
    panel.style.cssText = 'position:fixed;inset:auto;margin:0;box-sizing:border-box;width:min(226px,calc(100vw - 16px));padding:8px;background:Canvas;color:CanvasText;border:1px solid color-mix(in srgb,CanvasText 20%,Canvas);border-radius:12px;box-shadow:0 6px 24px #0003;font:13px/1.4 system-ui';
    const download = button('下载长图 PNG');
    const copy = button('复制长图到剪贴板');
    for (const control of [download, copy]) control.style.cssText = 'display:block;width:100%;border:0;border-radius:6px;background:transparent;padding:8px;color:inherit;font:inherit;cursor:pointer;text-align:start';
    const status = document.createElement('div');
    status.setAttribute('role', 'status');
    status.style.cssText = 'color:GrayText;font-size:12px;padding:0 8px;overflow-wrap:anywhere';
    panel.append(download, copy, status);
    holder.append(toggle, panel);
    holder.addEventListener('click', event => event.stopPropagation());
    panel.addEventListener('toggle', () => toggle.setAttribute('aria-expanded', String(panel.matches(':popover-open'))));
    toggle.onclick = event => {
      event.preventDefault();
      panel.togglePopover();
      if (!panel.matches(':popover-open')) return;
      const anchor = toggle.getBoundingClientRect();
      const rect = panel.getBoundingClientRect();
      panel.style.left = `${Math.max(8, Math.min(innerWidth - rect.width - 8, anchor.right - rect.width))}px`;
      panel.style.top = `${Math.max(8, anchor.bottom + rect.height + 8 < innerHeight ? anchor.bottom + 4 : anchor.top - rect.height - 4)}px`;
      download.focus();
    };

    let pending = false;
    let cached;
    async function exportImage(kind) {
      if (pending) return;
      const post = postPhotos(article);
      if (!allowed || post?.id !== id) { status.textContent = '帖子图片已变化，请重新打开菜单'; return; }
      pending = true;
      panel.setAttribute('aria-busy', 'true');
      download.disabled = copy.disabled = true;
      status.textContent = `正在拼接 ${post.images.length} 张图片…`;
      const key = post.images.join('\n');
      const png = cached?.key === key ? Promise.resolve(cached.blob) : (async () => {
        const response = await chrome.runtime.sendMessage({ type: 'BAP_PHOTO_STITCH', images: post.images });
        if (response?.error === 'Unknown message') throw new Error('BAP 后台仍在运行旧版，请重新加载扩展并刷新帖子');
        if (!response?.ok) throw new Error(response?.error || '无法生成长图');
        if (!allowed || !holder.isConnected || postPhotos(article)?.images.join('\n') !== key) throw new Error('帖子或站点权限已变化');
        const encoded = response.value.png;
        const bytes = Uint8Array.fromBase64?.(encoded) ?? Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
        const blob = new Blob([bytes], { type: 'image/png' });
        cached = { key, blob };
        return blob;
      })();
      // Start clipboard writing within the user gesture; supply the PNG when ready.
      try {
        if (kind === 'copy') {
          if (!navigator.clipboard?.write || !window.ClipboardItem) throw new Error('浏览器不支持复制图片，可改用下载');
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
          status.textContent = '长图已复制';
        } else {
          const blob = await png;
          const url = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = url;
          link.download = `x-${id}-long.png`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 30000);
          status.textContent = '已提交下载';
        }
      } catch (error) {
        status.textContent = error.name === 'NotAllowedError' ? '无法写入剪贴板，请保持当前标签页在前台或改用下载' : error.message;
        void png.catch(() => {});
      } finally {
        pending = false;
        panel.removeAttribute('aria-busy');
        download.disabled = copy.disabled = false;
      }
    }
    download.onclick = () => void exportImage('download');
    copy.onclick = () => void exportImage('copy');
    return holder;
  }

  function scan() {
    scanTimer = undefined;
    if (!allowed) { document.querySelectorAll(marker).forEach(node => node.remove()); return; }
    for (const article of [...document.querySelectorAll('article')].slice(0, 250)) {
      const existing = article.querySelector(marker);
      const post = postPhotos(article);
      if (!post) { existing?.remove(); continue; }
      const share = [...article.querySelectorAll('button, [role="button"]')].find(control => own(article, control) &&
        (/^(?:share|shareTweet)$/.test(control.dataset.testid || '') || /^(?:share(?: post| tweet)?|分享|分享帖子|分享推文)$/i.test(control.getAttribute('aria-label') || '')));
      const bar = share?.closest('[role="group"]');
      if (!bar) { existing?.remove(); continue; }
      if (existing?.dataset.tweetId === post.id && existing.parentElement === bar) continue;
      existing?.remove();
      let slot = share;
      while (slot.parentElement !== bar) slot = slot.parentElement;
      bar.insertBefore(makeControls(article, post.id), slot);
    }
  }

  function schedule() { if (scanTimer === undefined) scanTimer = setTimeout(scan, 120); }
  async function refresh() {
    const { allowedOrigins } = await chrome.storage.sync.get({ allowedOrigins: '' });
    allowed = String(allowedOrigins).split(/[\s,]+/).some(pattern => {
      if (pattern === '*') return true;
      if (pattern.startsWith('*.')) return location.hostname.endsWith(`.${pattern.slice(2).toLowerCase()}`);
      if (pattern.includes('://')) { try { return new URL(pattern).origin === location.origin; } catch { return false; } }
      return location.hostname === pattern.toLowerCase();
    });
    schedule();
  }
  new MutationObserver(mutations => {
    if (mutations.some(mutation => mutation.attributeName !== 'style' || mutation.target.closest('[data-testid="tweetPhoto"]'))) schedule();
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'src', 'style', 'data-testid', 'aria-label'] });
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'sync' && changes.allowedOrigins) void refresh(); });
  void refresh();
})();
