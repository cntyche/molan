import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nativeName, origin, root } from '../common.mjs';

// Test transport: only replace Edge's registry lookup + Native Port. The worker,
// generated Windows launcher, framed host, MCP and both Edge processes are real.
export async function bridge(worker, env) {
  execFileSync(process.execPath, ['setup.mjs', '--prepare'], { cwd: root, windowsHide: true });
  const manifest = JSON.parse(readFileSync(join(root, 'local', `${nativeName}.json`), 'utf8'));
  if (!manifest.allowed_origins.includes(origin)) throw new Error('Origin mismatch');
  await worker.evaluate(name => {
    let resolve;
    const messages = [];
    self.take = () => messages.length ? messages.shift() : new Promise(r => { resolve = r; });
    function send(msg) {
      if (resolve) { resolve(msg); resolve = null; }
      else messages.push(msg);
    }
    chrome.runtime.connectNative = host => {
      if (host !== name) throw new Error('Wrong native name');
      send({ type: 'connect' });
      return {
        onMessage: { addListener: handle => { self.deliver = handle; } },
        onDisconnect: { addListener: () => {} },
        disconnect: () => send({ type: 'disconnect' }),
        postMessage: send
      };
    };
  }, manifest.name);
  let child;
  async function run() {
    const start = await worker.evaluate(() => self.take());
    if (start.type !== 'connect') throw new Error('Missing native port');
    child = spawn(process.env.ComSpec, ['/d', '/c', manifest.path, origin, '--parent-window=0'], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...env }
    });
    let pending = Buffer.alloc(0);
    child.stdout.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4 && pending.length >= pending.readUInt32LE() + 4) {
        const end = pending.readUInt32LE() + 4;
        const message = JSON.parse(pending.subarray(4, end).toString());
        pending = pending.subarray(end);
        void worker.evaluate(msg => self.deliver(msg), message).catch(() => {});
      }
    });
    while (true) {
      const msg = await worker.evaluate(() => self.take());
      if (msg.type === 'disconnect') return;
      const data = Buffer.from(JSON.stringify(msg));
      const header = Buffer.alloc(4);
      header.writeUInt32LE(data.length);
      child.stdin.write(header);
      child.stdin.write(data);
    }
  }
  void run().catch(err => { if (!err.message.includes('closed')) console.error(err.message); });
  return () => child?.stdin.end();
}
