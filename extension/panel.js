const $ = id => document.getElementById(id);
const port = chrome.runtime.connect({ name: 'panel' });
let state = {};
let selected;
let preparingShare = false;
let activeTabId;
let activeTabQuery;

function message(text) {
  $('message').textContent = text || '';
  $('message').hidden = !text;
}

function showConfig() {
  $('config').value = state.configs?.[$('client').value] ?? '';
  $('copy').textContent = $('client').value === 'CLI' ? '复制命令' : '复制配置';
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
  $('shot').hidden = true;
  port.postMessage({ type: 'preview', number, tab });
}

function renderTasks(sessions) {
  $('tasks').hidden = !sessions.length;
  if (!sessions.some(s => s.number === selected?.number && s.tabs.some(t => t.id === selected.tab))) hide();
  const rows = sessions.map(s => {
    const row = document.createElement('div');
    row.className = 'task';
    const info = document.createElement('div');
    const title = document.createElement('strong');
    const detail = document.createElement('small');
    const tab = s.tabs.find(t => t.id === s.active);
    title.textContent = `${s.number} · ${tab?.host ?? '暂无页面'}`;
    detail.textContent = `${s.tabs.length} 页 · ${tab?.shared ? '共享原标签 · ' : ''}${s.busy ? '正在执行' : '上次操作'} ${s.action}`;
    info.append(title, detail);
    const view = document.createElement('button');
    view.textContent = '预览';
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
}

function renderShare(error = state.shareError) {
  const pending = state.pendingShare;
  const onCurrentTab = !!pending && pending.tabId === activeTabId;
  const preparing = preparingShare || state.preparingShare;
  const available = state.sharingAvailable === true;
  $('sharing').hidden = state.mode !== 'on';
  $('share').hidden = onCurrentTab;
  $('share').disabled = preparing || !available || pending?.connecting === true;
  $('cancel-share').hidden = !pending;
  $('cancel-share').disabled = preparing;
  $('share-note').textContent = preparing ? '正在准备共享…' : pending
    ? `${pending.host} · ${pending.connecting ? '正在接入，Edge 可能显示调试提示。'
      : onCurrentTab ? '已准备共享。请让 Agent 调用 browser_attach。'
        : '另一个标签页已准备共享。共享当前标签页可替换它。'}`
    : state.sessions?.some(session => session.tabs.some(tab => tab.shared)) ? '有标签页已接入，可在下方会话查看。'
      : '共享后，Agent 可以接着操作原网页。接入时 Edge 会显示调试提示。';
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
  $('status').textContent = { on: '已连接', off: '未开启', starting: '连接中', stopping: '停止中' }[next.mode];
  $('title').textContent = on ? (sessions.length ? '后台运行中' : '等待 Agent 接入') : '后台已关闭';
  $('summary').textContent = on ? `${sessions.length} 个会话 · ${sessions.reduce((n, s) => n + s.tabs.length, 0)} 个页面` : '独立运行，不占用鼠标和键盘';
  $('toggle').disabled = !['on', 'off'].includes(next.mode);
  $('toggle').querySelector('span').textContent = on ? '停止全部并断开' : '开启后台';
  $('guide').hidden = on;
  renderShare();
  $('setup').hidden = !on;
  if (on && !wasOn) {
    $('client').replaceChildren(...Object.keys(next.configs).map(name => new Option(name, name)));
    showConfig();
  }
  renderTasks(sessions);
  $('note').textContent = on ? '30 分钟无请求将自动断开。停止时关闭隔离页、结束共享并保留原标签。' : '开启后，同一 Windows 账号下的本地程序可调用默览。';
  if (!on || !wasOn) message(next.message);
}

port.onMessage.addListener(msg => {
  if (msg.type === 'state') render(msg);
  if (msg.type === 'error') { hide(); message(msg.error); }
  if (msg.type === 'preview' && msg.number === selected?.number && msg.tab === selected.tab) {
    $('shot').src = 'data:image/jpeg;base64,' + msg.jpeg;
    $('shot').hidden = false;
    $('caption').textContent = `会话 ${msg.number} · 页面 ${msg.tab} · ${new Date().toLocaleTimeString()}`;
    $('preview').scrollIntoView({ block: 'nearest' });
  }
});
port.onDisconnect.addListener(() => {
  $('toggle').disabled = true;
  $('share').disabled = true;
  $('cancel-share').disabled = true;
  message('扩展已重载，请重新打开面板。');
});
chrome.tabs.onActivated.addListener(refreshActiveTab);
void refreshActiveTab();
$('toggle').onclick = () => port.postMessage({ type: state.mode === 'on' ? 'stop' : 'start' });
$('share').onclick = async () => {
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
  }
};
$('cancel-share').onclick = () => port.postMessage({ type: 'cancel-share', id: state.pendingShare?.id });
$('client').onchange = showConfig;
$('refresh').onclick = () => preview(selected.number, selected.tab);
$('hide').onclick = hide;
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('config').value);
    $('copy').textContent = '已复制';
    setTimeout(showConfig, 1700);
  } catch {
    $('config').select();
    message('请按 Ctrl+C 复制已选中的配置。');
  }
};
import { within } from './timeout.js';
