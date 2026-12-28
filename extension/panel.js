const $ = id => document.getElementById(id);
const port = chrome.runtime.connect({ name: 'panel' });
let state = {};
let selected;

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
    detail.textContent = `${s.tabs.length} 页 · ${s.busy ? '正在执行' : '上次操作'} ${s.action}`;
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
  $('setup').hidden = !on;
  if (on && !wasOn) {
    $('client').replaceChildren(...Object.keys(next.configs).map(name => new Option(name, name)));
    showConfig();
  }
  renderTasks(sessions);
  $('note').textContent = on ? '仅允许可信的本机程序调用。30 分钟无请求将自动断开。停止后，所有后台页面及临时登录状态都会关闭。' : '开启后，同一 Windows 账号下的本地程序可调用独立 Edge。不会共享日常浏览器的登录状态。';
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
port.onDisconnect.addListener(() => { $('toggle').disabled = true; message('扩展已重载，请重新打开面板。'); });
$('toggle').onclick = () => port.postMessage({ type: state.mode === 'on' ? 'stop' : 'start' });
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
