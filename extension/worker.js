const panels = new Set();
let native = null;
let state = { mode: 'off' };

function publish(event) {
  for (const port of panels) {
    try { port.postMessage(event); } catch { panels.delete(port); }
  }
}

function update(next) {
  state = next;
  const on = state.mode === 'on';
  void chrome.action.setBadgeText({ text: on ? String(state.sessions.length || 'ON') : '' });
  void chrome.action.setBadgeBackgroundColor({ color: '#147263' });
  publish({ type: 'state', ...state });
}

function start() {
  if (native) return;
  update({ mode: 'starting' });
  const port = chrome.runtime.connectNative('local.edge_quiet.host');
  native = port;
  port.onMessage.addListener(msg => {
    if (native !== port) return;
    switch (msg.type) {
      case 'ready': update({ mode: 'on', sessions: msg.sessions, configs: msg.configs }); break;
      case 'sessions':
        if (state.mode === 'on') update({ ...state, sessions: msg.sessions });
        break;
      case 'stopped':
        native = null;
        port.disconnect();
        update({ mode: 'off', message: msg.reason });
        break;
      case 'error': case 'preview': publish(msg); break;
    }
  });
  port.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message;
    if (native !== port) return;
    native = null;
    const message = state.mode === 'stopping' ? '' : `无法连接本机服务。请先双击 install.cmd，再重新开启。${error ?? ''}`;
    update({ mode: 'off', message });
  });
}

chrome.runtime.onConnect.addListener(panel => {
  if (panel.name !== 'panel' || panel.sender?.url !== chrome.runtime.getURL('panel.html')) return;
  panels.add(panel);
  panel.onDisconnect.addListener(() => panels.delete(panel));
  panel.postMessage({ type: 'state', ...state });
  panel.onMessage.addListener(msg => {
    if (msg.type === 'start') return start();
    if (!native || state.mode !== 'on') return;
    if (msg.type === 'stop') update({ mode: 'stopping' });
    if (['preview', 'stop', 'end'].includes(msg.type)) native.postMessage(msg);
  });
});
