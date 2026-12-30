import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { userInfo } from 'node:os';

export const root = fileURLToPath(new URL('.', import.meta.url));
export const nativeName = 'local.edge_quiet.host';
export const origin = 'chrome-extension://molhkofgdkafghkdeadhdahecjaebbji/';
// Separate Windows installations/users without exposing a localhost TCP server.
const account = Buffer.from(userInfo().homedir.toLowerCase()).toString('base64url');
export const pipe = `\\\\.\\pipe\\edge-quiet.v1.${account}${process.env.EDGE_QUIET_TEST_ID ?? ''}`;
export const version = '1.1.0';

export function configs() {
  const command = process.execPath;
  const args = [join(root, 'mcp.mjs')];
  return {
    '通用 MCP': JSON.stringify({ mcpServers: { edge_quiet: { command, args } } }, null, 2),
    'OpenCode V2': JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      mcp: { servers: { edge_quiet: { type: 'local', command: [command, ...args], protocol: 'legacy' } } }
    }, null, 2),
    'Codex': `[mcp_servers.edge_quiet]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}`,
    'CLI': `node "${join(root, 'cli.mjs')}" list`
  };
}
