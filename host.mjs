import net from 'node:net';
import { configs, origin, pipe } from './common.mjs';
import { Engine } from './engine.mjs';

// Edge launches this process for one Native Messaging port. No listener survives that port.
if (process.argv[2] !== origin) process.exit(2);
const sockets = new Set();
let stopping = false;
let lastUse = Date.now();
let changed;
const engine = new Engine(() => {
  changed ??= setTimeout(() => {
    changed = undefined;
    if (!stopping) send({ type: 'sessions', sessions: engine.summary() });
  }, 80);
});

function send(message) {
  let data = Buffer.from(JSON.stringify(message));
  if (data.length > 1024 * 1024) data = Buffer.from(JSON.stringify({ type: 'error', error: '预览太大，请通过 Agent 截图。' }));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(data.length);
  process.stdout.write(Buffer.concat([length, data]));
}

const server = net.createServer(socket => {
  sockets.add(socket);
  socket.setTimeout(45000, () => socket.destroy());
  socket.once('close', () => sockets.delete(socket));
  socket.on('error', () => socket.destroy());
  let input = '';
  socket.setEncoding('utf8');
  const read = async chunk => {
    input += chunk;
    if (input.length > 200000) return socket.destroy();
    if (!input.includes('\n')) return;
    socket.off('data', read);
    try {
      const { session, name, args } = JSON.parse(input);
      if (typeof session !== 'string' || !/^(mcp|cli):[a-zA-Z0-9_-]{1,64}$/.test(session) || typeof name !== 'string') {
        throw new Error('无效的会话或操作');
      }
      lastUse = Date.now();
      const result = await engine.call(session, name, args);
      socket.end(JSON.stringify({ result }));
    } catch (err) {
      socket.end(JSON.stringify({ error: String(err.message).slice(0, 1400) }));
    }
  };
  socket.on('data', read);
});
server.maxConnections = 32;

async function stop(reason) {
  if (stopping) return;
  stopping = true;
  clearInterval(idle);
  clearTimeout(changed);
  if (server.listening) server.close();
  for (const socket of sockets) socket.destroy();
  await engine.stop();
  if (process.stdout.writable) send({ type: 'stopped', reason });
  process.stdin.pause();
  process.stdout.end(() => process.exit(0));
}

const idle = setInterval(() => {
  const now = Date.now();
  if (now - lastUse >= 30 * 60000) return void stop('空闲 30 分钟，已自动停止。');
  for (const s of engine.sessions.values()) {
    if (!s.pending && now - s.last >= 15 * 60000) void engine.end(s.number);
  }
}, 30000);

async function control(message) {
  if (stopping) return;
  if (message.type === 'stop') return stop('');
  if (message.type === 'end') return engine.end(message.number);
  if (message.type === 'preview') {
    const { number, tab } = message;
    const jpeg = await engine.preview(number, tab);
    if (!stopping) send({ type: 'preview', number, tab, jpeg });
  }
}

let buffer = Buffer.alloc(0);
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const size = buffer.readUInt32LE();
    if (size > 4096) return void stop('扩展消息过长。');
    if (buffer.length < size + 4) break;
    const json = buffer.subarray(4, size + 4).toString('utf8');
    buffer = buffer.subarray(size + 4);
    try {
      void control(JSON.parse(json)).catch(err => send({ type: 'error', error: err.message }));
    } catch { return void stop('扩展消息格式异常。'); }
  }
});
process.stdin.on('end', () => void stop(''));
process.stdin.on('error', () => void stop(''));
process.stdout.on('error', () => void stop(''));
server.on('error', err => void stop(err.code === 'EADDRINUSE' ? '另一份 Edge 扩展正在运行，请先停止它。' : err.message));
server.listen(pipe, () => send({ type: 'ready', configs: configs(), sessions: [] }));
