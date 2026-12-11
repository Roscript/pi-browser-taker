import WebSocket from 'ws';

const endpoint = 'ws://127.0.0.1:9222/devtools/browser';

export async function connectEdgeDebug({ onApproval = () => {}, timeoutMs = 90000 } = {}) {
  try {
    // Edge's approval-only server can return HTTP 404 until a WebSocket asks for access.
    await fetch('http://127.0.0.1:9222/json/version', { signal: AbortSignal.timeout(2000) });
  } catch {
    throw new Error('Edge 调试端口 9222 未响应。请在 edge://inspect/#remote-debugging 打开远程调试。');
  }
  onApproval();
  const socket = new WebSocket(endpoint, { handshakeTimeout: timeoutMs });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', error => reject(new Error('Edge 未接受调试连接。请检查 edge://inspect/#remote-debugging 和授权弹窗。', { cause: error })));
  });
  socket.on('error', () => { socket.close(); });

  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timeout);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) {
      clearTimeout(request.timeout);
      request.reject(new Error('Edge 调试连接已断开'));
    }
    pending.clear();
  });
  function call(method, params = {}, sessionId) {
    if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Edge 调试连接已断开'));
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { pending.delete(id); reject(new Error(`${method} 超时`)); }, 25000);
      pending.set(id, { timeout, resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  return { call, close: () => socket.close() };
}
