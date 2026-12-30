import { LivePage } from './live-page.js';
import { within } from './timeout.js';

const panels = new Set();
const shared = new Map();
const attaching = new Set();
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
  void chrome.action.setBadgeBackgroundColor({ color: '#2446b6' });
  publish({ type: 'state', ...state });
}

function showOffer(shareError) {
  if (state.mode !== 'on') return;
  const offer = pendingShare && { id: pendingShare.id, tabId: pendingShare.debuggee.tabId,
    host: new URL(pendingShare.origin).host, connecting: pendingShare.connecting };
  update({ ...state, preparingShare: offering, pendingShare: offer, shareError });
  reportShareStatus();
}

function reportShareStatus() {
  if (state.mode !== 'on') return;
  const attached = [...shared.values()].filter(page => page.claimed).length;
  const pending = offering ? undefined : state.pendingShare;
  const phase = !chrome.debugger ? 'permission_required' : offering ? 'preparing' :
    pending ? (pending.connecting ? 'connecting' : 'ready') : state.shareError ? 'error' : attached ? 'attached' : 'idle';
  native?.postMessage({ type: 'shared:status', extensionVersion: chrome.runtime.getManifest().version,
    phase, site: pending?.host, attached, message: state.shareError });
}

function clearOffer(page, error) {
  if (pendingShare !== page) return;
  pendingShare = undefined;
  showOffer(error);
}

async function release(page, detach = true) {
  if (shared.get(page.debuggee.tabId) !== page) return;
  shared.delete(page.debuggee.tabId);
  page.closed = true;
  clearOffer(page, '标签页的调试连接已断开，请重新共享。');
  if (page.claimed) {
    native?.postMessage({ type: 'shared:closed', id: page.id });
    reportShareStatus();
  }
  if (detach) await chrome.debugger.detach(page.debuggee).catch(() => {});
}

function releaseAll() {
  if (pendingShare) clearOffer(pendingShare);
  for (const page of shared.values()) void release(page);
}

async function tabOrigin(tabId) {
  const targets = await within(chrome.debugger.getTargets(), 3000, 'Edge 未及时返回网页信息，请关闭面板后重试。');
  const target = targets.find(target => target.tabId === tabId);
  const url = URL.parse(target?.url);
  return url && ['http:', 'https:'].includes(url.protocol) ? url.origin : null;
}

async function offer(port, tabId) {
  if (offering) throw new Error('正在准备共享标签页，请稍后重试。');
  if (pendingShare?.connecting) throw new Error('请等待当前标签页接入完成，或先撤回共享。');
  if (pendingShare?.debuggee.tabId === tabId) throw new Error('当前标签页已经准备共享。');
  offering = true;
  showOffer();
  try {
    const tab = await within(chrome.tabs.get(tabId), 2500, 'Edge 未及时返回选中的标签页。');
    if (!tab?.id || tab.incognito) throw new Error('请在普通 Edge 窗口的网页标签上开启共享。');
    if (shared.has(tab.id)) throw new Error('这个标签页已经在共享。');
    const origin = await tabOrigin(tab.id);
    if (!origin) throw new Error('只能共享当前打开的 HTTP 或 HTTPS 网页。');
    if (native !== port || state.mode !== 'on') return;
    pendingShare = new LivePage(tab.id, origin, crypto.randomUUID());
  } finally {
    offering = false;
  }
}

async function attach(page) {
  const { tabId } = page.debuggee;
  if (attaching.has(tabId)) throw new Error('Edge 仍在处理此前的接入，请重新打开默览面板后再试。');
  const connection = chrome.debugger.attach(page.debuggee, '1.3');
  attaching.add(tabId);
  try {
    await within(connection, 4000, 'Edge 调试连接未响应，请检查该标签的调试提示或已打开的开发者工具。');
    attaching.delete(tabId);
  } catch (error) {
    void connection.then(() => chrome.debugger.detach(page.debuggee)).catch(() => {}).finally(() => attaching.delete(tabId));
    throw error;
  }
}

async function claim(port, page) {
  const { tabId } = page.debuggee;
  const checkOffer = () => {
    if (native !== port || state.mode !== 'on' || pendingShare !== page || page.closed) {
      throw new Error('共享已取消，请在 Edge 面板重新共享。');
    }
  };
  page.connecting = true;
  showOffer();
  try {
    if (await tabOrigin(tabId) !== page.origin) throw new Error('该标签页已关闭或离开授权的网站，请重新共享。');
    checkOffer();
    await attach(page);
    shared.set(tabId, page);
    checkOffer();
    const details = await within(page.send('Page.enable').then(() => page.describe()), 4500,
      'Edge 已建立调试连接，但原网页未响应。请确认该页能正常打开后重新共享。');
    checkOffer();
    page.claimed = true;
    clearOffer(page);
    return { ...details, id: page.id };
  } catch (error) {
    clearOffer(page, `无法接入共享标签页：${error.message}`);
    void release(page);
    throw error;
  }
}

async function sharedCommand(port, { request, id, name, args }) {
  try {
    let result;
    if (name === 'claim') {
      if (offering) throw new Error('正在准备共享标签页，请稍后重试。');
      const page = pendingShare;
      if (!page || state.mode !== 'on') throw new Error('请先打开要继续操作的 Edge 标签，在默览面板点「共享当前标签页」。');
      if (page.connecting) throw new Error('该标签页已经在接入，请在默览面板查看状态。');
      result = await claim(port, page);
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

chrome.debugger?.onEvent.addListener(({ tabId }, method, params) => {
  const page = shared.get(tabId);
  if (page && method === 'Page.frameNavigated' && !params.frame.parentId) {
    page.refs.clear();
    if (URL.parse(params.frame.url)?.origin !== page.origin) void release(page);
  }
});
chrome.debugger?.onDetach.addListener(({ tabId }) => {
  const page = shared.get(tabId);
  if (page) void release(page, false);
});
chrome.tabs.onRemoved.addListener(tabId => {
  if (pendingShare?.debuggee.tabId === tabId) clearOffer(pendingShare, '待共享的标签页已关闭。');
});

function start() {
  if (native) return;
  update({ mode: 'starting' });
  const port = chrome.runtime.connectNative('local.edge_quiet.host');
  native = port;
  port.onMessage.addListener(msg => {
    if (native !== port) return;
    switch (msg.type) {
      case 'ready':
        update({ mode: 'on', sessions: msg.sessions, configs: msg.configs,
          sharingAvailable: msg.sharedProtocol === 1 && !!chrome.debugger });
        reportShareStatus();
        break;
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
    if (msg.type === 'cancel-share') {
      const page = pendingShare;
      if (page && page.id === msg.id && !offering) {
        clearOffer(page);
        void release(page);
      }
      return;
    }
    if (msg.type === 'stop') {
      update({ mode: 'stopping' });
      releaseAll();
    }
    if (['preview', 'stop', 'end'].includes(msg.type)) native.postMessage(msg);
  });
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.type !== 'share' || sender.url !== chrome.runtime.getURL('panel.html')) return;
  if (!native || !state.sharingAvailable || state.mode !== 'on') {
    reply({ error: '默览当前不能共享标签页，请重新加载扩展并开启后台。' });
    return;
  }
  const port = native;
  void offer(port, msg.tabId).then(() => {
    if (native === port) showOffer();
    reply({ ok: native === port && state.mode === 'on' });
  }, error => {
    if (native === port) showOffer(error.message);
    reply({ error: error.message });
  });
  return true;
});
