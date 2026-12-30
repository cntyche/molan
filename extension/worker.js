import { LivePage } from './live-page.js';

const panels = new Set();
const shared = new Map();
let native = null;
let state = { mode: 'off' };
let pendingShare;
let offering = false;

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

function showOffer() {
  if (state.mode === 'on') update({ ...state, pendingShare: pendingShare && { host: new URL(pendingShare.origin).host } });
}

async function release(page, detach = true) {
  if (shared.get(page.debuggee.tabId) !== page) return;
  shared.delete(page.debuggee.tabId);
  page.closed = true;
  if (pendingShare === page) {
    pendingShare = undefined;
    showOffer();
  }
  if (page.claimed) native?.postMessage({ type: 'shared:closed', id: page.id });
  if (detach) await chrome.debugger.detach(page.debuggee).catch(() => {});
}

function releaseAll() {
  for (const page of shared.values()) void release(page);
}

async function offer(port) {
  if (offering || pendingShare) throw new Error('请先接入或撤回正在等待共享的标签页。');
  offering = true;
  let page;
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id || tab.incognito) throw new Error('请在普通 Edge 窗口的网页标签上开启共享。');
    if (shared.has(tab.id)) throw new Error('这个标签页已经在共享。');
    const target = (await chrome.debugger.getTargets()).find(target => target.tabId === tab.id);
    const url = URL.parse(target?.url);
    if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('只能共享当前打开的 HTTP 或 HTTPS 网页。');
    page = new LivePage(tab.id, url.origin, crypto.randomUUID());
    await chrome.debugger.attach(page.debuggee, '1.3');
    shared.set(tab.id, page);
    await page.send('Page.enable');
    await page.describe();
    if (native !== port || state.mode !== 'on' || page.closed) throw new Error('共享已取消。');
    pendingShare = page;
    showOffer();
  } catch (error) {
    if (page) await release(page);
    throw error;
  } finally {
    offering = false;
  }
}

async function sharedCommand(port, { request, id, name, args }) {
  try {
    let result;
    if (name === 'claim') {
      const page = pendingShare;
      if (!page || state.mode !== 'on') throw new Error('请先打开要继续操作的 Edge 标签，在静航面板点「共享当前标签页」。');
      pendingShare = undefined;
      showOffer();
      try {
        result = { ...await page.describe(), id: page.id };
        page.claimed = true;
      } catch (error) {
        await release(page);
        throw error;
      }
    } else {
      const page = [...shared.values()].find(page => page.id === id && page.claimed);
      if (name === 'release') {
        if (page) await release(page);
      } else {
        if (!page || state.mode !== 'on') throw new Error('共享已结束，请在 Edge 扩展重新共享该页。');
        result = await page.run(name, args);
      }
    }
    if (native === port) port.postMessage({ type: 'shared:reply', request, result });
  } catch (error) {
    if (native === port) port.postMessage({ type: 'shared:reply', request, error: error.message });
  }
}

chrome.debugger.onEvent.addListener(({ tabId }, method, params) => {
  const page = shared.get(tabId);
  if (page && method === 'Page.frameNavigated' && !params.frame.parentId) {
    page.refs.clear();
    if (URL.parse(params.frame.url)?.origin !== page.origin) void release(page);
  }
});
chrome.debugger.onDetach.addListener(({ tabId }) => {
  const page = shared.get(tabId);
  if (page) void release(page, false);
});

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
        releaseAll();
        port.disconnect();
        update({ mode: 'off', message: msg.reason });
        break;
      case 'error': case 'preview': publish(msg); break;
      case 'shared:command': void sharedCommand(port, msg); break;
    }
  });
  port.onDisconnect.addListener(() => {
    const error = chrome.runtime.lastError?.message;
    if (native !== port) return;
    native = null;
    releaseAll();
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
    if (msg.type === 'share') {
      void offer(native).catch(error => publish({ type: 'error', error: error.message }));
      return;
    }
    if (msg.type === 'cancel-share') {
      if (pendingShare) void release(pendingShare);
      return;
    }
    if (msg.type === 'stop') {
      update({ mode: 'stopping' });
      releaseAll();
    }
    if (['preview', 'stop', 'end'].includes(msg.type)) native.postMessage(msg);
  });
});
