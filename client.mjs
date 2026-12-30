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
        reject(new Error('默览未连接。请在 Edge 的默览面板点击「开启后台」；如提示未注册，请先运行 install.cmd。'));
      } else reject(err);
    });
    socket.once('end', () => {
      try {
        const { result, error } = JSON.parse(response);
        if (name === 'browser_status' && error === '未知操作') {
          return resolve({
            phase: 'host_reload_required',
            message: 'Edge 的本机服务仍是旧版（不支持 browser_status）。请在 edge://extensions/ 重新加载「默览 · Molan」，再开启后台。'
          });
        }
        if (error) reject(new Error(error));
        else resolve(result);
      } catch { reject(new Error('后台连接中断，请检查 Edge 扩展。')); }
    });
  });
}
