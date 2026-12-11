import { allowedOrigin } from './drive-mode.js';

const postHost = /^(?:www\.|mobile\.)?(?:x\.com|twitter\.com)$/;
const maxPhotos = 20;
const maxSourceBytes = 12 * 1024 * 1024;

function postOrigin(raw) {
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && postHost.test(url.hostname)) return url.origin;
  } catch {}
}

export function photoSources(images) {
  if (!Array.isArray(images) || images.length < 2 || images.length > maxPhotos) throw new Error('仅支持 2 至 20 张图片');
  const seen = new Set();
  return images.map(raw => {
    const url = new URL(raw);
    if (url.origin !== 'https://pbs.twimg.com' || url.username || url.password || !/^\/media\/[\w-]+(?:\.(?:jpe?g|png|webp))?$/i.test(url.pathname)) {
      throw new Error('无法识别帖子图片地址');
    }
    const key = url.pathname.replace(/\.(?:jpe?g|png|webp)$/i, '');
    if (seen.has(key)) throw new Error('帖子图片重复');
    seen.add(key);
    const format = url.searchParams.get('format');
    url.search = /^(?:jpe?g|png|webp)$/.test(format || '') ? `format=${format}` : '';
    url.hash = '';
    // Request a large rendition. Fall back to the rendition used on the page.
    const displayed = new URL(url);
    const size = new URL(raw).searchParams.get('name');
    if (/^(?:thumb|small|medium|large|orig|\d{2,5}x\d{2,5})$/.test(size || '')) displayed.searchParams.set('name', size);
    url.searchParams.set('name', 'large');
    return [...new Set([url.href, displayed.href])];
  });
}

export function longImageLayout(images) {
  const ratio = images.reduce((sum, image) => sum + image.height / image.width, 0);
  const width = Math.max(1, Math.floor(Math.min(1440, ...images.map(image => image.width), (16000 - images.length) / ratio, Math.sqrt(16_000_000 / ratio))));
  const heights = images.map(image => Math.max(1, Math.round(width * image.height / image.width)));
  return { width, heights, height: heights.reduce((sum, height) => sum + height, 0) };
}

async function loadPhoto(sources, fetchImpl) {
  for (const url of sources) {
    try {
      const response = await fetchImpl(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(8000) });
      const type = response.headers.get('content-type')?.split(';')[0];
      if (!response.ok || !/^image\/(?:jpeg|png|webp)$/.test(type || '')) continue;
      const reader = response.body.getReader();
      const chunks = [];
      let bytes = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.length;
          if (bytes > maxSourceBytes) throw new Error('图片文件过大');
          chunks.push(value);
        }
      } finally { await reader.cancel().catch(() => {}); }
      return await createImageBitmap(new Blob(chunks, { type }));
    } catch { /* The displayed rendition may be available when the large one is not. */ }
  }
  throw new Error('无法读取原图');
}

let stitching = false;
export async function stitchTweetPhotos(message, sender, settings, fetchImpl = fetch) {
  const origin = postOrigin(sender.url);
  if (!origin || sender.frameId !== 0 || sender.tab?.id == null || postOrigin(sender.tab.url) !== origin || !allowedOrigin(origin, settings.allowedOrigins)) {
    throw new Error('请先在 BAP 弹窗允许当前 X 站点');
  }
  if (stitching) throw new Error('已有长图正在生成，请稍后重试');
  const sources = photoSources(message.images);
  stitching = true;
  const bitmaps = new Array(sources.length);
  try {
    // Small batches preserve order and limit concurrent decoding memory.
    for (let offset = 0; offset < sources.length; offset += 4) {
      const batch = await Promise.allSettled(sources.slice(offset, offset + 4).map(async (urls, index) => {
        bitmaps[offset + index] = await loadPhoto(urls, fetchImpl);
      }));
      const failure = batch.findIndex(result => result.status === 'rejected');
      if (failure !== -1) throw new Error(`第 ${offset + failure + 1} 张图片读取失败，请重试`);
    }
    const { width, heights, height } = longImageLayout(bitmaps);
    if (height > 16000) throw new Error('图片比例过长，无法生成长图');
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    let top = 0;
    for (const [index, bitmap] of bitmaps.entries()) {
      context.drawImage(bitmap, 0, top, width, heights[index]);
      top += heights[index];
    }
    const png = await canvas.convertToBlob({ type: 'image/png' });
    if (png.size > 24 * 1024 * 1024) throw new Error('长图文件过大');
    const bytes = new Uint8Array(await png.arrayBuffer());
    // Each full chunk is divisible by three, so only the last chunk is padded.
    const chunks = [];
    for (let start = 0; start < bytes.length; start += 24576) chunks.push(btoa(String.fromCharCode(...bytes.subarray(start, start + 24576))));
    return { png: chunks.join('') };
  } finally {
    for (const bitmap of bitmaps) bitmap?.close();
    stitching = false;
  }
}
