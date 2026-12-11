setInterval(() => chrome.runtime.sendMessage({ type: 'BAP_KEEPALIVE_PING' }).catch(() => {}), 20000);
