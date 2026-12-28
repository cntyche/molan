import { createConnection } from 'node:net';
import { pipe } from './common.mjs';

export function request(session, name, args = {}) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(pipe);
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(40000, () => socket.destroy(new Error('等待后台超时。请先检查页面状态，再决定是否重试。')));
    socket.once('connect', () => socket.write(JSON.stringify({ session, name, args }) + '\n'));
    socket.on('data', chunk => { response += chunk; });
    socket.once('error', err => {
      if (['ENOENT', 'ECONNREFUSED', 'EACCES'].includes(err.code)) {
        reject(new Error('静航未连接。请先运行 install.cmd，在 Edge 的「静航」扩展中点击「开启后台」。'));
      } else reject(err);
    });
    socket.once('end', () => {
      try {
        const { result, error } = JSON.parse(response);
        if (error) reject(new Error(error));
        else resolve(result);
      } catch { reject(new Error('后台连接中断，请检查 Edge 扩展。')); }
    });
  });
}
