import { friendlyError } from './drive-mode.js';
const byId = id => document.getElementById(id);
const fields = byId('fields');
const model = byId('model');
const status = byId('status');
const defaults = {
  allowedOrigins: '', truncateHtmlChars: 80000,
  translateLanguage: '简体中文', translateModel: '',
};
let saved;

async function loadModels() {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'BAP_TRANSLATE_MODELS' });
    if (!response?.ok) throw new Error(response?.error || 'Pi 未响应');
    for (const item of response.value) {
      const value = `${item.provider}/${item.id}`;
      const existing = Array.from(model.options).find(option => option.value === value);
      const label = `${item.name || item.id} [${item.provider}]`;
      if (existing) existing.textContent = label;
      else model.add(new Option(label, value));
    }
    if (!response.value.length) byId('modelStatus').textContent = '启动 Pi 后可查看可用模型。';
  } catch (error) {
    byId('modelStatus').textContent = `无法获取模型列表：${friendlyError(error.message)}。已保留当前选择。`;
  }
}

try {
  saved = await chrome.storage.sync.get(defaults);
  byId('origins').value = saved.allowedOrigins;
  byId('maxHtml').value = saved.truncateHtmlChars;
  byId('language').value = saved.translateLanguage;
  if (saved.translateModel) model.add(new Option(saved.translateModel, saved.translateModel));
  model.value = saved.translateModel;
  fields.disabled = false;
  void loadModels();
} catch (error) {
  status.textContent = `无法读取设置：${error.message}。请重新打开设置页。`;
}

byId('reloadExtension').onclick = () => {
  status.textContent = '正在重新加载扩展…';
  chrome.runtime.reload();
};

const debugUrl = 'edge://inspect/#remote-debugging';
const debugCheck = byId('debugCheck');
const debugOpen = byId('debugOpen');
const debugStatus = byId('debugStatus');
async function checkEdgeDebug() {
  if (debugCheck.disabled) return;
  debugCheck.disabled = true;
  debugStatus.textContent = '正在检查本机 Edge 调试端口…';
  try {
    await fetch('http://127.0.0.1:9222/json/version', { credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(2000) });
    debugStatus.textContent = '端口 9222 可达。Pi 发起验证时，请在 Edge 授权弹窗中选择「允许」。';
    debugOpen.hidden = true;
  } catch {
    debugStatus.textContent = '端口 9222 未响应。要在当前 Edge 实例里做端到端验证，请打开远程调试。';
    debugOpen.hidden = false;
  } finally { debugCheck.disabled = false; }
}
debugCheck.onclick = checkEdgeDebug;
debugOpen.onclick = async () => {
  try { await chrome.tabs.create({ url: debugUrl }); }
  catch { debugStatus.textContent = `请在 Edge 地址栏打开 ${debugUrl}`; }
};
debugCheck.closest('details').addEventListener('toggle', event => {
  if (event.currentTarget.open) void checkEdgeDebug();
});

byId('settings').onsubmit = async event => {
  event.preventDefault();
  const values = {
    allowedOrigins: byId('origins').value,
    truncateHtmlChars: Number(byId('maxHtml').value) || defaults.truncateHtmlChars,
    translateLanguage: byId('language').value || defaults.translateLanguage,
    translateModel: model.value,
  };
  // Save edited fields only, preserving changes made from an open popup.
  const updates = Object.fromEntries(Object.entries(values).filter(([key, value]) => saved[key] !== value));
  fields.disabled = true;
  try {
    if (Object.keys(updates).length) await chrome.storage.sync.set(updates);
    saved = values;
    byId('maxHtml').value = values.truncateHtmlChars;
    byId('language').value = values.translateLanguage;
    status.textContent = '设置已保存';
  } catch (error) {
    status.textContent = `保存失败：${error.message}`;
  } finally {
    fields.disabled = false;
  }
};
