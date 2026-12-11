import { allowedOrigin } from './drive-mode.js';

export function isVideoUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'video.twimg.com' && !url.port &&
      !url.username && !url.password && /\.mp4$/i.test(url.pathname);
  } catch { return false; }
}

export function selectTweetVideo(tweet, tweetId) {
  if (!tweet || String(tweet.id_str ?? tweet.rest_id ?? '') !== tweetId) return null;
  const media = tweet.mediaDetails ?? tweet.legacy?.extended_entities?.media ?? [];
  if (!Array.isArray(media)) return null;
  return media.flatMap(item => item?.video_info?.variants ?? [])
    .filter(v => v && (v.content_type === 'video/mp4' || v.type === 'video/mp4') && isVideoUrl(v.url))
    .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0))[0]?.url ?? null;
}

// Self-contained: Chrome serializes this function into MAIN world. No eval or closures.
export function extractVideoFromPage(tweetId) {
  const valid = value => {
    try { const u = new URL(value); return u.protocol === 'https:' && u.hostname === 'video.twimg.com' && !u.port && !u.username && !u.password && /\.mp4$/i.test(u.pathname); }
    catch { return false; }
  };
  const own = (article, node) => node.closest('article') === article && !node.closest('[data-testid="quoteTweet"], div[role="link"]');
  const idOf = article => {
    const links = Array.from(article.querySelectorAll('a[href*="/status/"]')).filter(a => own(article, a));
    const link = links.find(a => a.querySelector('time')) ?? links[0];
    return link?.getAttribute('href')?.match(/\/status\/(\d+)/)?.[1];
  };
  const articles = Array.from(document.querySelectorAll('article')).slice(0, 250).filter(a => idOf(a) === tweetId);
  for (const article of articles) {
    const roots = [article, ...Array.from(article.querySelectorAll('[data-testid="videoPlayer"], video')).filter(n => own(article, n))];
    const queue = [];
    for (const element of roots) for (const key of Object.keys(element)) {
      if (key.startsWith('__reactFiber$') || key.startsWith('__reactProps$')) queue.push([element[key], 0]);
    }
    const seen = new WeakSet(); let count = 0, best = null, bitrate = -1;
    for (let index = 0; index < queue.length && count < 6000; index++) {
      const [value, depth] = queue[index];
      if (!value || typeof value !== 'object' || seen.has(value)) continue;
      seen.add(value); count++;
      // Only consume media attached directly to the matching tweet, never nested quotes/replies.
      if (String(value.rest_id ?? value.id_str ?? '') === tweetId) {
        const media = value.legacy?.extended_entities?.media;
        if (Array.isArray(media)) for (const item of media) for (const variant of item?.video_info?.variants ?? []) {
          if (variant?.content_type === 'video/mp4' && valid(variant.url) && (Number(variant.bitrate) || 0) > bitrate) {
            best = variant.url; bitrate = Number(variant.bitrate) || 0;
          }
        }
      }
      if (depth >= 16) continue;
      // Do not traverse the DOM, fiber siblings or quoted/replied tweet subtrees.
      for (const key of Object.keys(value).slice(0, 100)) {
        if (['stateNode', 'sibling', 'child', 'alternate', 'quoted_status_result', 'quoted_status', 'retweeted_status_result', 'in_reply_to_status', 'replies'].includes(key)) continue;
        let next; try { next = value[key]; } catch { continue; }
        if (next && typeof next === 'object' && queue.length < 12000) queue.push([next, depth + 1]);
      }
    }
    if (best) return best;
    for (const video of article.querySelectorAll('video')) if (own(article, video) && valid(video.currentSrc)) return video.currentSrc;
  }
  return null;
}

export async function downloadTweetVideo(message, sender, settings, api = chrome, fetcher = fetch) {
  const isX = value => { try { const u = new URL(value); return u.protocol === 'https:' && /^(?:www\.|mobile\.)?(?:x\.com|twitter\.com)$/.test(u.hostname); } catch { return false; } };
  if (!sender.tab || !Number.isInteger(sender.tab.id) || sender.frameId !== 0 || !isX(sender.tab.url) ||
      !isX(sender.url) || new URL(sender.url).origin !== new URL(sender.tab.url).origin ||
      !allowedOrigin(sender.tab.url, settings.allowedOrigins) || !allowedOrigin(sender.url, settings.allowedOrigins)) {
    throw new Error('Video download requires an allowed X tab');
  }
  const tweetId = message.tweetId;
  if (typeof tweetId !== 'string' || !/^\d{1,25}$/.test(tweetId)) throw new Error('Invalid tweet ID');
  if (message.type === 'BAP_VIDEO_DOWNLOAD_STATUS') {
    if (!Number.isInteger(message.downloadId)) throw new Error('Invalid download ID');
    const key = `video-download-${message.downloadId}`;
    const record = (await api.storage.session.get(key))[key];
    if (!record || record.tabId !== sender.tab.id || record.tweetId !== tweetId) throw new Error('Unknown video download');
    const [item] = await api.downloads.search({ id: message.downloadId });
    if (!item) throw new Error('Video download no longer available');
    return { downloadId: item.id, state: item.state, error: item.error };
  }
  let url = null;
  try {
    const response = await fetcher(`https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&lang=en&token=1`, {
      credentials: 'omit', signal: AbortSignal.timeout(10000),
    });
    if (response.ok) {
      const tweet = await response.json();
      if (tweet?.id_str === tweetId) url = selectTweetVideo(tweet, tweetId);
    }
  } catch { /* Public API may be unavailable; inspect the matching on-page tweet. */ }
  if (!url) {
    const results = await api.scripting.executeScript({ target: { tabId: sender.tab.id, frameIds: [0] }, world: 'MAIN', func: extractVideoFromPage, args: [tweetId] });
    url = results?.[0]?.result;
  }
  if (!isVideoUrl(url)) throw new Error('No matching downloadable MP4 found');
  // Recheck navigation/authorization after the async lookup and before downloading.
  const tab = await api.tabs.get(sender.tab.id);
  if (!isX(tab.url) || new URL(tab.url).origin !== new URL(sender.url).origin || !allowedOrigin(tab.url, settings.allowedOrigins)) throw new Error('X tab changed during video lookup');
  const current = await api.storage.sync.get({ allowedOrigins: '' });
  if (!allowedOrigin(tab.url, current.allowedOrigins)) throw new Error('Video download origin is no longer allowed');
  const downloadId = await api.downloads.download({ url, filename: `x-${tweetId}.mp4`, conflictAction: 'uniquify' });
  await api.storage.session.set({ [`video-download-${downloadId}`]: { tabId: sender.tab.id, tweetId } });
  return { downloadId };
}
