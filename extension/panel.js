const $ = id => document.getElementById(id);
const port = chrome.runtime.connect({ name: 'panel' });
let state = {};
let selected;
let preparingShare = false;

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
  $('sharing').hidden = state.mode !== 'on';
  $('share').hidden = !!pending;
  $('share').disabled = preparingShare;
  $('cancel-share').hidden = !pending;
  $('share-note').textContent = preparingShare ? '正在准备共享…' : pending
    ? `${pending.host} · ${pending.connecting ? '正在接入，Edge 可能显示调试提示。' : '已准备共享。请让 Agent 调用 browser_attach。'}`
    : '共享后，Agent 可以接着操作原网页。接入时 Edge 会显示调试提示。';
  $('share-error').textContent = error || '';
  $('share-error').hidden = !error;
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
  if (!on || next.pendingShare || next.shareError) preparingShare = false;
  renderShare();
  $('setup').hidden = !on;
  if (on && !wasOn) {
    $('client').replaceChildren(...Object.keys(next.configs).map(name => new Option(name, name)));
    showConfig();
  }
  renderTasks(sessions);
  $('note').textContent = on ? '30 分钟无请求将自动断开。停止时关闭隔离页、结束共享并保留原标签。' : '开启后，同一 Windows 账号下的本地程序可调用静航。';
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
$('toggle').onclick = () => port.postMessage({ type: state.mode === 'on' ? 'stop' : 'start' });
$('share').onclick = async () => {
  preparingShare = true;
  renderShare('');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('找不到当前标签页，请切到要共享的网页后重试。');
    port.postMessage({ type: 'share', tabId: tab.id });
  } catch (error) {
    preparingShare = false;
    renderShare(error.message);
  }
};
$('cancel-share').onclick = () => port.postMessage({ type: 'cancel-share' });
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
