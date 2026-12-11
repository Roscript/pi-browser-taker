import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { runInNewContext } from 'node:vm';
import { downloadTweetVideo, extractVideoFromPage, isVideoUrl, selectTweetVideo } from '../extension/video-download.js';

const low = 'https://video.twimg.com/amplify_video/9/vid/avc1/low.mp4?tag=1';
const high = 'https://video.twimg.com/amplify_video/9/vid/avc1/high.mp4';
const variants = [{ content_type: 'video/mp4', bitrate: 256000, url: low }, { content_type: 'application/x-mpegURL', bitrate: 9999999, url: 'https://video.twimg.com/a.m3u8' }, { content_type: 'video/mp4', bitrate: 2176000, url: high }];
const tweet = { id_str: '123', mediaDetails: [{ video_info: { variants } }] };
const sender = { tab: { id: 7, url: 'https://x.com/user/status/123' }, frameId: 0, url: 'https://x.com/home' };
function harness() {
  const downloads = [], scripts = [];
  const api = {
    storage: { sync: { get: async () => ({ allowedOrigins: 'https://x.com' }) }, session: { set: async () => {}, get: async () => ({ 'video-download-42': { tabId: 7, tweetId: '123' } }) } },
    tabs: { get: async () => sender.tab },
    scripting: { executeScript: async args => { scripts.push(args); return [{ result: low }]; } },
    downloads: { download: async args => { downloads.push(args); return 42; } },
  };
  return { api, downloads, scripts };
}
test('CDN URL validation rejects alternate hosts, credentials, ports, protocols and non MP4', () => {
  assert.ok(isVideoUrl(low));
  for (const value of [null, '', 'http://video.twimg.com/a.mp4', 'https://video.twimg.com.evil/a.mp4', 'https://video.twimg.com@evil/a.mp4', 'https://user@video.twimg.com/a.mp4', 'https://video.twimg.com:444/a.mp4', 'https://video.twimg.com/a.m3u8', 'https://video.twimg.com/a?x=.mp4', 'blob:https://x.com/123']) assert.equal(isVideoUrl(value), false, String(value));
});
test('highest MP4 bitrate is scoped to exact tweet identity and direct media', () => {
  assert.equal(selectTweetVideo(tweet, '123'), high);
  assert.equal(selectTweetVideo(tweet, '456'), null);
  assert.equal(selectTweetVideo({ id_str: '123', quoted_status: tweet }, '123'), null);
  assert.equal(selectTweetVideo({ rest_id: '123', legacy: { extended_entities: { media: tweet.mediaDetails } } }, '123'), high);
});
test('API is preferred, credentials omitted, download filename and ID returned with control OFF', async () => {
  const h = harness(); let request;
  const result = await downloadTweetVideo({ tweetId: '123' }, sender, { allowedOrigins: 'x.com', agentControl: 'OFF' }, h.api, async (...args) => { request = args; return { ok: true, json: async () => tweet }; });
  assert.deepEqual(result, { downloadId: 42 }); assert.equal(h.scripts.length, 0);
  assert.ok(request[0].includes('id=123')); assert.equal(request[1].credentials, 'omit');
  assert.deepEqual(h.downloads, [{ url: high, filename: 'x-123.mp4', conflictAction: 'uniquify' }]);
});
test('untrusted sender or missing allowlist is rejected before fetch, injection or download', async () => {
  for (const [who, origins] of [[{}, '*'], [{ ...sender, frameId: 1 }, '*'], [{ ...sender, url: 'https://evil.test/' }, '*'], [{ ...sender, tab: { id: 7, url: 'https://evil.test/' } }, '*'], [sender, '']]) {
    const h = harness();
    await assert.rejects(downloadTweetVideo({ tweetId: '123' }, who, { allowedOrigins: origins }, h.api, () => { throw new Error('must not fetch'); }), /allowed X tab/);
    assert.equal(h.scripts.length + h.downloads.length, 0);
  }
});
test('API identity mismatch uses serialized MAIN fallback and revalidates its URL', async () => {
  const h = harness();
  await downloadTweetVideo({ tweetId: '123' }, sender, { allowedOrigins: 'x.com' }, h.api, async () => ({ ok: true, json: async () => ({ ...tweet, id_str: '456' }) }));
  assert.equal(h.scripts[0].world, 'MAIN'); assert.equal(h.scripts[0].func, extractVideoFromPage); assert.deepEqual(h.scripts[0].args, ['123']); assert.equal(h.downloads[0].url, low);
  h.api.scripting.executeScript = async () => [{ result: 'https://evil.test/a.mp4' }];
  await assert.rejects(downloadTweetVideo({ tweetId: '123' }, sender, { allowedOrigins: '*' }, h.api, async () => { throw Error('offline'); }), /No matching/);
  assert.equal(h.downloads.length, 1);
});
test('navigation or allowlist removal during lookup prevents download', async () => {
  for (const change of ['navigation', 'allowlist']) {
    const h = harness();
    if (change === 'navigation') h.api.tabs.get = async () => ({ url: 'https://evil.test/' });
    else h.api.storage.sync.get = async () => ({ allowedOrigins: '' });
    await assert.rejects(downloadTweetVideo({ tweetId: '123' }, sender, { allowedOrigins: 'x.com' }, h.api, async () => ({ ok: true, json: async () => tweet })), /changed|no longer allowed/);
    assert.equal(h.downloads.length, 0);
  }
});
test('download status reports interrupted and rejects another tab download', async () => {
  const h = harness();
  h.api.downloads.search = async () => [{ id: 42, state: 'interrupted', error: 'SERVER_FORBIDDEN' }];
  const status = await downloadTweetVideo({ type: 'BAP_VIDEO_DOWNLOAD_STATUS', tweetId: '123', downloadId: 42 }, sender, { allowedOrigins: 'x.com' }, h.api);
  assert.deepEqual(status, { downloadId: 42, state: 'interrupted', error: 'SERVER_FORBIDDEN' });
  h.api.downloads.search = async () => [{ id: 42, state: 'complete' }];
  assert.equal((await downloadTweetVideo({ type: 'BAP_VIDEO_DOWNLOAD_STATUS', tweetId: '123', downloadId: 42 }, sender, { allowedOrigins: 'x.com' }, h.api)).state, 'complete');
  await assert.rejects(downloadTweetVideo({ type: 'BAP_VIDEO_DOWNLOAD_STATUS', tweetId: '123', downloadId: 42 }, { ...sender, tab: { ...sender.tab, id: 8 } }, { allowedOrigins: 'x.com' }, h.api), /Unknown video download/);
  await assert.rejects(downloadTweetVideo({ type: 'BAP_VIDEO_DOWNLOAD_STATUS', tweetId: '456', downloadId: 42 }, sender, { allowedOrigins: 'x.com' }, h.api), /Unknown video download/);
});
test('MAIN extractor works without module closures and ignores quoted/reply sources', () => {
  const link = { closest: selector => selector === 'article' ? article : null, querySelector: () => ({}), getAttribute: () => '/user/status/123' };
  const video = { closest: selector => selector === 'article' ? article : null, currentSrc: low };
  const article = { querySelectorAll: selector => selector === 'a[href*="/status/"]' ? [link] : [video] };
  article.__reactFiber$test = { memoizedProps: { tweet: { rest_id: '123', legacy: { extended_entities: { media: tweet.mediaDetails } }, quoted_status_result: { result: { rest_id: '456', legacy: { extended_entities: { media: [{ video_info: { variants: [{ content_type: 'video/mp4', bitrate: 9999999, url: low }] } }] } } } } } } };
  article.__reactFiber$test.return = article.__reactFiber$test;
  const context = { URL, document: { querySelectorAll: () => [article] } };
  assert.equal(runInNewContext(`(${extractVideoFromPage.toString()})('123')`, context), high);
  assert.equal(runInNewContext(`(${extractVideoFromPage.toString()})('456')`, context), null);
  delete article.__reactFiber$test;
  assert.equal(runInNewContext(`(${extractVideoFromPage.toString()})('123')`, context), low);
});
