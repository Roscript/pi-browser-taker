import { allowedOrigin, friendlyError, normalizeMode } from './drive-mode.js';

const byId = id => document.getElementById(id);
const mode = byId('mode');
const target = byId('target');
const allow = byId('allow');
let site;

async function currentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function send(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error(response?.error || '扩展后台未响应');
  return response.value;
}

async function showShortcut() {
  const badge = byId('shortcut');
  // Display only the shortcut declared in the manifest; there is no in-extension
  // shortcut editor. When the browser has not registered it, stay silent.
  try {
    const commands = await chrome.commands.getAll();
    badge.textContent = commands.find(item => item.name === 'start-picker')?.shortcut || '';
  } catch {
    badge.textContent = '';
  }
  badge.hidden = !badge.textContent;
}

byId('pick').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  byId('pickStatus').textContent = '';
  try {
    const tab = await currentTab();
    if (tab?.id == null) throw new Error('未找到当前标签页');
    // The background injects the current content script when a tab still runs a
    // copy from before the last extension reload.
    const result = await send({ type: 'BAP_START_PICKER_TAB', tabId: tab.id });
    if (!result?.ok) throw new Error(result?.error || '选取器未响应');
    window.close();
  } catch (error) {
    byId('pickStatus').textContent = `无法启动选取。${friendlyError(error.message)}`;
    button.disabled = false;
  }
};

async function loadMode() {
  try {
    const settings = await chrome.storage.sync.get({ agentControl: 'OFF' });
    mode.value = normalizeMode(settings.agentControl);
    mode.disabled = false;
  } catch (error) {
    byId('modeStatus').textContent = `无法读取模式：${error.message}`;
  }
}

mode.onchange = async () => {
  mode.disabled = true;
  try {
    await chrome.storage.sync.set({ agentControl: mode.value });
    byId('modeStatus').textContent = '';
    mode.disabled = false;
  } catch (error) {
    byId('modeStatus').textContent = `无法保存模式：${error.message}`;
    await loadMode();
  }
};

async function refreshSessions(lockId) {
  const retry = byId('retry');
  const status = byId('status');
  retry.disabled = target.disabled = true;
  status.textContent = '正在连接本地 Pi…';
  try {
    if (lockId) await send({ type: 'BAP_LOCK', id: lockId });
    const { instances, lockedId, startError } = await send({ type: 'BAP_STATE' });
    target.replaceChildren(...instances.map(item => new Option(item.displayName, item.id)));
    if (startError) { byId('pickStatus').textContent = startError; void send({ type: 'BAP_CLEAR_START_ERROR' }).catch(() => {}); }
    if (instances.length) {
      target.value = lockedId;
      target.disabled = false;
      status.textContent = `已发现 ${instances.length} 个可选会话`;
    } else {
      target.add(new Option('暂无会话', ''));
      status.textContent = '请启动 Pi 后重新连接。';
    }
  } catch (error) {
    target.replaceChildren(new Option('会话不可用', ''));
    status.textContent = `连接失败：${friendlyError(error.message)}。可点「重新连接」重试。`;
  } finally {
    retry.disabled = false;
  }
}

byId('retry').onclick = () => refreshSessions();
target.onchange = () => refreshSessions(target.value);

function showPermission(patterns) {
  const permitted = allowedOrigin(site.origin, patterns);
  allow.disabled = permitted;
  allow.textContent = permitted ? `已允许 ${site.host}` : `允许 ${site.host}`;
}

async function loadSite() {
  try {
    const tab = await currentTab();
    if (!tab?.url) return;
    const url = new URL(tab.url);
    if (url.protocol !== 'https:' || !/^(?:www\.|mobile\.)?(?:x\.com|twitter\.com)$/.test(url.hostname)) return;
    site = url;
    byId('video').hidden = false;
    const settings = await chrome.storage.sync.get({ allowedOrigins: '' });
    showPermission(settings.allowedOrigins);
  } catch (error) {
    if (site) byId('videoStatus').textContent = `无法读取站点权限：${error.message}`;
  }
}

allow.onclick = async () => {
  allow.disabled = true;
  try {
    const { allowedOrigins } = await chrome.storage.sync.get({ allowedOrigins: '' });
    let patterns = allowedOrigins;
    if (!allowedOrigin(site.origin, patterns)) {
      patterns = [patterns, site.origin].filter(Boolean).join('\n');
      await chrome.storage.sync.set({ allowedOrigins: patterns });
    }
    showPermission(patterns);
    byId('videoStatus').textContent = '';
  } catch (error) {
    byId('videoStatus').textContent = `无法保存站点权限：${error.message}`;
    allow.disabled = false;
  }
};

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'sync') return;
  if (changes.agentControl) mode.value = normalizeMode(changes.agentControl.newValue);
  if (site && changes.allowedOrigins) showPermission(changes.allowedOrigins.newValue);
});

void showShortcut();
void loadMode();
void loadSite();
void refreshSessions();
