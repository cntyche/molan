const $ = id => document.getElementById(id);
const port = chrome.runtime.connect({ name: 'panel' });
let state = {};
let selected;
let preparingShare = false;
let activeTabId;
let activeTabQuery;
let copyTimer;
let returnToControl;

const menus = [$('help-button'), $('settings-button')];
function navigate(button) {
  const current = menus.find(item => item.getAttribute('aria-expanded') === 'true');
  const next = current === button ? null : button;
  for (const item of menus) {
    item.setAttribute('aria-expanded', String(item === next));
    $(item.getAttribute('aria-controls')).hidden = item !== next;
  }
  $('home').hidden = $('brand').hidden = !!next;
  $('back').hidden = $('page-title').hidden = !next;
  $('page-title').textContent = next?.title ?? '';
  window.scrollTo(0, 0);
  (next ? $('back') : current)?.focus({ preventScroll: true });
}
for (const item of menus) item.onclick = () => navigate(item);
$('back').onclick = () => navigate(null);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('home').hidden && !event.defaultPrevented) {
    event.preventDefault();
    navigate(null);
  }
});

// Only preferences live in the popup. Configuration text still comes from the host.
for (const id of ['show-stats', 'show-action']) {
  const input = $(id);
  const saved = localStorage.getItem(id);
  if (saved !== null) input.checked = saved === 'true';
  input.onchange = () => {
    localStorage.setItem(id, String(input.checked));
    renderSummary(state.sessions ?? []);
    renderTasks(state.sessions ?? []);
  };
}

function message(text) {
  $('message').textContent = text || '';
  $('message').hidden = !text;
  if (text) $('message').scrollIntoView({ block: 'nearest' });
}

function expandConfig(expanded) {
  $('view-config').setAttribute('aria-expanded', String(expanded));
  $('view-config').querySelector('span').textContent = expanded ? '收起配置' : '查看配置';
  $('config').hidden = !expanded;
  if (expanded) $('config').scrollIntoView({ block: 'nearest' });
}

function showConfig() {
  clearTimeout(copyTimer);
  const client = $('client').value;
  const config = state.configs?.[client] ?? '';
  $('config').value = config;
  $('copy').querySelector('span').textContent = client === 'CLI' ? '复制命令' : '复制配置';
  $('copy').disabled = $('view-config').disabled = !config;
  $('copy-note').hidden = !!config;
  $('copy-note').textContent = config ? '' : '暂无可用配置，请重新开启后台。';
  if (!config) expandConfig(false);
}

function hide() {
  selected = null;
  $('preview').hidden = true;
  $('shot').removeAttribute('src');
}

function preview(number, tab) {
  selected = { number, tab };
  message('');
  $('caption').textContent = `会话 ${number} · 页面 ${tab} · 获取中…`;
  $('preview').hidden = false;
  $('refresh').disabled = true;
  $('shot').hidden = true;
  $('preview').scrollIntoView({ block: 'nearest' });
  port.postMessage({ type: 'preview', number, tab });
}

function renderSummary(sessions) {
  $('summary').hidden = state.mode !== 'on' || (sessions.length > 0 && !$('show-stats').checked);
  $('summary').textContent = sessions.length
    ? `${sessions.length} 个会话 · ${sessions.reduce((n, s) => n + s.tabs.length, 0)} 个页面`
    : '等待 Agent 接入';
}

function renderTasks(sessions) {
  $('tasks').hidden = !sessions.length;
  if (!sessions.some(s => s.number === selected?.number && s.tabs.some(t => t.id === selected.tab))) hide();
  const focused = document.activeElement;
  const focusedSession = focused?.closest('.task')?.dataset.number;
  const rows = sessions.map(s => {
    const row = document.createElement('div');
    row.className = 'task';
    row.dataset.number = s.number;
    const info = document.createElement('div');
    const title = document.createElement('strong');
    const detail = document.createElement('small');
    const tab = s.tabs.find(t => t.id === s.active);
    title.textContent = `${s.number} · ${tab?.host ?? '暂无页面'}`;
    const pages = `${s.tabs.length} 页${tab?.shared ? ' · 共享原标签' : ''}`;
    const action = `${s.busy ? '正在执行' : '上次操作'} ${s.action}`;
    detail.textContent = $('show-action').checked ? `${pages} · ${action}` : pages;
    info.title = `${title.textContent}\n${pages} · ${action}`;
    info.append(title, detail);
    const view = document.createElement('button');
    view.className = 'view';
    view.textContent = '预览';
    view.setAttribute('aria-controls', 'preview');
    view.disabled = !tab;
    view.onclick = () => preview(s.number, s.active);
    const end = document.createElement('button');
    end.className = 'end';
    end.textContent = '结束';
    end.onclick = () => port.postMessage({ type: 'end', number: s.number });
    row.append(info, view, end);
    return row;
  });
  $('sessions').replaceChildren(...rows);
  // A session update can arrive while the user is navigating its buttons.
  if (focusedSession) {
    const row = rows.find(row => row.dataset.number === focusedSession);
    const target = row?.querySelector(`.${focused.className}:enabled`) ?? row?.querySelector('.end')
      ?? $('sessions').querySelector('.view:enabled') ?? $('settings-button');
    target.focus({ preventScroll: !!row });
  }
}

function renderShare(error = state.shareError) {
  const pending = state.pendingShare;
  const onCurrentTab = !!pending && pending.tabId === activeTabId;
  const preparing = preparingShare || state.preparingShare;
  const available = state.sharingAvailable === true;
  const wasCancelling = document.activeElement === $('cancel-share');
  $('sharing').hidden = state.mode !== 'on';
  $('share').hidden = onCurrentTab;
  $('share').disabled = preparing || !available || pending?.connecting === true;
  $('cancel-share').hidden = !pending;
  $('cancel-share').disabled = preparing;
  if (wasCancelling && !pending) $('share').focus();
  $('share-note').textContent = preparing ? '正在准备共享…' : pending
    ? `${pending.host} · ${pending.connecting ? '正在接入…'
      : onCurrentTab ? '已准备共享' : '另一页已准备共享，共享当前页将替换它。'}`
    : '';
  $('share-note').hidden = !preparing && !pending;
  if (!available && state.mode === 'on') error ||= '默览的扩展或本机服务尚未更新，或 Edge 缺少调试权限。请在 edge://extensions/ 重新加载默览，再开启后台。';
  $('share-error').textContent = error || '';
  $('share-error').hidden = !error;
}

async function refreshActiveTab() {
  const query = chrome.tabs.query({ active: true, currentWindow: true });
  activeTabQuery = query;
  const [tab] = await query.catch(() => []);
  if (activeTabQuery !== query) return;
  activeTabId = tab?.id;
  renderShare();
}

function render(next) {
  const wasOn = state.mode === 'on';
  state = next;
  const on = next.mode === 'on';
  const sessions = next.sessions ?? [];
  document.body.classList.toggle('on', on);
  const [status, action] = {
    on: ['已连接', '停止全部并断开'],
    off: ['未开启', '开启后台'],
    starting: ['连接中', '连接中…'],
    stopping: ['停止中', '断开中…'],
    disconnected: ['已断开', '连接已断开']
  }[next.mode];
  $('status').textContent = status;
  $('subject').textContent = next.mode === 'disconnected' ? '面板' : '后台';
  renderSummary(sessions);
  $('toggle').disabled = !['on', 'off'].includes(next.mode);
  $('toggle').querySelector('span').textContent = action;
  renderShare();
  $('start-setup').hidden = on;
  $('start-setup').textContent = action;
  $('start-setup').disabled = next.mode !== 'off';
  $('setup').hidden = $('view-config').hidden = !on;
  if (on && !wasOn) {
    const clients = Object.keys(next.configs ?? {});
    $('client').replaceChildren(...clients.map(name => new Option(name, name)));
    $('client').disabled = !clients.length;
    const saved = localStorage.getItem('client');
    if (clients.includes(saved)) $('client').value = saved;
    expandConfig(false);
    showConfig();
  } else if (!on) {
    clearTimeout(copyTimer);
    expandConfig(false);
    $('config').value = '';
    $('copy-note').hidden = true;
  }
  if (returnToControl && !$('toggle').disabled) {
    if (document.activeElement === document.body) {
      (returnToControl === $('start-setup') && on ? $('client') : returnToControl).focus();
    }
    returnToControl = null;
  }
  renderTasks(sessions);
  if (!on || !wasOn) message(next.message);
}

port.onMessage.addListener(msg => {
  if (msg.type === 'state') render(msg);
  if (msg.type === 'error') { hide(); message(msg.error); }
  if (msg.type === 'preview' && msg.number === selected?.number && msg.tab === selected.tab) {
    $('shot').src = 'data:image/jpeg;base64,' + msg.jpeg;
  }
});
port.onDisconnect.addListener(() => {
  render({ mode: 'disconnected', message: '扩展已重载，请重新打开面板。' });
});
chrome.tabs.onActivated.addListener(refreshActiveTab);
void refreshActiveTab();
$('toggle').onclick = $('start-setup').onclick = event => {
  returnToControl = event.currentTarget.matches(':focus-visible') ? event.currentTarget : null;
  port.postMessage({ type: state.mode === 'on' ? 'stop' : 'start' });
};
$('share').onclick = async () => {
  const keyboard = $('share').matches(':focus-visible');
  preparingShare = true;
  renderShare('');
  let error;
  try {
    const [tab] = await within(chrome.tabs.query({ active: true, currentWindow: true }), 3000, 'Edge 未及时返回当前标签页，请重新打开默览面板。');
    if (!tab?.id) throw new Error('找不到当前标签页，请切到要共享的网页后重试。');
    const response = await within(chrome.runtime.sendMessage({ type: 'share', tabId: tab.id }), 8500,
      '默览扩展未确认共享。请在 edge://extensions/ 重新加载默览后再试。');
    if (!response?.ok) throw new Error(response?.error ?? '默览尚未更新，无法确认共享状态。');
  } catch (err) {
    error = err.message;
  } finally {
    preparingShare = false;
    renderShare(error);
    if (keyboard && document.activeElement === document.body) {
      $($('share').hidden ? 'cancel-share' : 'share').focus();
    }
  }
};
$('cancel-share').onclick = () => port.postMessage({ type: 'cancel-share', id: state.pendingShare?.id });
$('client').onchange = () => {
  localStorage.setItem('client', $('client').value);
  showConfig();
};
$('view-config').onclick = () => expandConfig($('config').hidden);
$('shot').onload = () => {
  if (!selected) return;
  $('shot').hidden = false;
  $('refresh').disabled = false;
  $('caption').textContent = `会话 ${selected.number} · 页面 ${selected.tab} · ${new Date().toLocaleTimeString()}`;
  $('preview').scrollIntoView({ block: 'nearest' });
};
$('shot').onerror = () => {
  if (!selected) return;
  $('refresh').disabled = false;
  $('caption').textContent = '无法显示截图，请刷新。';
};
$('refresh').onclick = () => preview(selected.number, selected.tab);
$('hide').onclick = () => {
  const row = document.querySelector(`.task[data-number="${selected.number}"]`);
  hide();
  row?.querySelector('.view').focus();
};
$('copy').onclick = async () => {
  const config = $('config').value;
  try {
    await navigator.clipboard.writeText(config);
    if (config !== $('config').value) return;
    $('copy-note').hidden = true;
    $('copy').querySelector('span').textContent = '已复制';
    clearTimeout(copyTimer);
    copyTimer = setTimeout(showConfig, 1700);
  } catch {
    if (config !== $('config').value) return;
    expandConfig(true);
    $('config').focus();
    $('config').select();
    $('copy-note').textContent = '请按 Ctrl+C 复制已选中的内容。';
    $('copy-note').hidden = false;
  }
};
import { within } from './timeout.js';
