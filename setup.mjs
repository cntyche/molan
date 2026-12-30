import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { appName, root, configs, nativeName, origin } from './common.mjs';

const [major, minor] = process.versions.node.split('.').map(Number);
if (process.platform !== 'win32' || major < 22 || (major === 22 && minor < 12)) {
  throw new Error('需要 Windows 和 Node.js 22.12 或更高版本。');
}
await Promise.all([import('playwright-core'), import('zod'), import('@modelcontextprotocol/sdk/server/mcp.js')]);
const dir = join(root, 'local');
const launcher = join(dir, 'molan.cmd');
const manifest = join(dir, `${nativeName}.json`);
mkdirSync(dir, { recursive: true });
const cmd = [
  '@echo off', 'setlocal DisableDelayedExpansion',
  `"${process.execPath.replaceAll('%', '%%')}" "%~dp0..\\host.mjs" "%~1"`, ''
];
writeFileSync(launcher, cmd.join('\r\n'));
writeFileSync(manifest, JSON.stringify({
  name: nativeName, description: `默览 · ${appName} Native Messaging Host`,
  path: launcher, type: 'stdio', allowed_origins: [origin]
}, null, 2));
const examples = configs();
for (const [key, path] of Object.entries({ '通用 MCP': 'mcp.json', 'OpenCode V2': 'opencode.json', 'Codex': 'codex.toml' })) {
  writeFileSync(join(dir, path), examples[key] + '\n');
}

if (process.argv.includes('--prepare')) {
  console.log('已生成本机文件，未注册 Native Messaging 服务：', dir);
} else {
  const key = `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${nativeName}`;
  execFileSync(join(process.env.SystemRoot, 'System32', 'reg.exe'), ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifest, '/f'], { windowsHide: true });
  console.log(`\n${appName} 已注册到当前 Windows 用户。\n\n1. 在 Edge 中访问 edge://extensions/，打开“开发人员模式”。\n2. 已安装时重新加载扩展；首次安装请选择“加载解压缩的扩展”：\n   ${join(root, 'extension')}\n3. 打开“默览 · ${appName}”，点击“开启后台”，复制适合你的 Agent 配置。\n\n配置示例：${dir}\n移动安装目录后请重新运行 install.cmd。\n`);
}
