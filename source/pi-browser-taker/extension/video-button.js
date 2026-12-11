(() => {
  if (location.protocol !== 'https:' || !/^(?:www\.|mobile\.)?(?:x\.com|twitter\.com)$/.test(location.hostname) || window.__BAP_VIDEO_BUTTON__) return;
  window.__BAP_VIDEO_BUTTON__ = true;
  let allowed = false, timer;
  const marker = '[data-testid="bap-video-download"]';
  const own = (article, node) => node.closest('article') === article && !node.closest('[data-testid="quoteTweet"], div[role="link"]');
  function tweetId(article) {
    const links = Array.from(article.querySelectorAll('a[href*="/status/"]')).filter(a => own(article, a));
    return (links.find(a => a.querySelector('time')) ?? links[0])?.getAttribute('href')?.match(/\/status\/(\d+)/)?.[1];
  }
  function scan() {
    timer = undefined;
    if (!allowed) { document.querySelectorAll(marker).forEach(b => b.remove()); return; }
    for (const article of Array.from(document.querySelectorAll('article')).slice(0, 250)) {
      const id = tweetId(article);
      const video = Array.from(article.querySelectorAll('video, [data-testid="videoPlayer"]')).some(n => own(article, n));
      const existing = article.querySelector(marker);
      if (!id || !video) { existing?.remove(); continue; }
      if (existing && existing.dataset.tweetId !== id) existing.remove();
      const buttons = Array.from(article.querySelectorAll('button, [role="button"]')).filter(n => own(article, n));
      const bookmark = buttons.find(b => /^(?:bookmark|removeBookmark)$/.test(b.dataset.testid || '') || /bookmark|书签/i.test(b.getAttribute('aria-label') || ''));
      const share = buttons.find(b => /^(?:share|shareTweet)$/.test(b.dataset.testid || '') || /^(?:share(?: post| tweet)?|分享|分享帖子|分享推文)$/i.test(b.getAttribute('aria-label') || ''));
      if (!share) continue;
      const bar = share.closest('[role="group"]') ?? share.parentElement?.parentElement;
      if (!bar || (bookmark && !bar.contains(bookmark))) continue;
      let slot = share;
      while (slot.parentElement && slot.parentElement !== bar) slot = slot.parentElement;
      if (slot.parentElement !== bar) continue;
      let button = article.querySelector(marker);
      if (!button) {
        button = document.createElement('button'); button.type = 'button';
        button.dataset.testid = 'bap-video-download'; button.dataset.tweetId = id;
        button.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;flex-shrink:0;border:0;border-radius:50%;background:transparent;color:inherit;cursor:pointer';
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '20'); svg.setAttribute('height', '20'); svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS(svg.namespaceURI, 'path'); path.setAttribute('fill', 'currentColor'); path.setAttribute('d', 'M11 3h2v10l4-4 1.4 1.4L12 16.8l-6.4-6.4L7 9l4 4V3zM4 17h2v3h12v-3h2v5H4z'); svg.append(path); button.append(svg);
        const state = (name, label) => { button.dataset.state = name; button.setAttribute('aria-label', label); button.title = label; };
        state('idle', '下载视频');
        button.addEventListener('click', async event => {
          event.preventDefault(); event.stopPropagation(); if (button.disabled) return;
          button.disabled = true; button.setAttribute('aria-busy', 'true'); state('busy', '正在获取视频…');
          try {
            const result = await chrome.runtime.sendMessage({ type: 'BAP_VIDEO_DOWNLOAD', tweetId: button.dataset.tweetId });
            if (!result?.ok) throw new Error(result?.error || '下载请求失败');
            state('busy', '视频下载中…');
            let finished = false;
            for (let attempt = 0; attempt < 150 && button.isConnected; attempt++) {
              await new Promise(resolve => setTimeout(resolve, 2000));
              const status = await chrome.runtime.sendMessage({ type: 'BAP_VIDEO_DOWNLOAD_STATUS', tweetId: button.dataset.tweetId, downloadId: result.value.downloadId });
              if (!status?.ok) throw new Error(status?.error || '无法查询下载状态');
              if (status.value.state === 'interrupted') throw new Error(status.value.error || '下载已中断');
              if (status.value.state === 'complete') { state('success', '视频下载完成'); finished = true; break; }
            }
            if (!finished && button.isConnected) state('pending', '下载尚未确认完成，请查看浏览器下载记录');
          } catch (error) { state('error', `下载失败：${error.message}`); }
          finally { button.disabled = false; button.removeAttribute('aria-busy'); }
        });
      }
      if (button.parentElement !== bar || button.nextElementSibling !== slot) bar.insertBefore(button, slot);
    }
  }
  const schedule = () => { if (timer === undefined) timer = setTimeout(scan, 120); };
  const refresh = async () => {
    const { allowedOrigins = '' } = await chrome.storage.sync.get({ allowedOrigins: '' });
    allowed = String(allowedOrigins).split(/[\s,]+/).filter(Boolean).some(pattern => {
      if (pattern === '*') return true;
      if (pattern.startsWith('*.')) return location.hostname.endsWith('.' + pattern.slice(2).toLowerCase());
      if (pattern.includes('://')) { try { return new URL(pattern).origin === location.origin; } catch { return false; } }
      return location.hostname === pattern.toLowerCase();
    });
    schedule();
  };
  new MutationObserver(schedule).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['href', 'data-testid', 'aria-label', 'src'] });
  chrome.storage.onChanged.addListener((changes, area) => { if (area === 'sync' && changes.allowedOrigins) void refresh(); });
  window.addEventListener('popstate', schedule);
  void refresh();
})();
