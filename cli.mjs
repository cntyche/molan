import { actions } from './actions.mjs';
import { request } from './client.mjs';
import { writeFile } from 'node:fs/promises';
import { z } from 'zod';

// A stable named session lets shell-only agents issue consecutive commands.
const argv = process.argv.slice(2);
const session = argv[0] === '--session' ? argv.splice(0, 2)[1] : 'default';
const command = argv.shift() ?? 'list';
try {
  if (command === 'list') {
    const tools = Object.entries(actions).map(([name, tool]) => ({
      name, description: tool.description, inputSchema: z.toJSONSchema(tool.inputSchema)
    }));
    console.log(JSON.stringify(tools, null, 2));
  } else {
    if (!session || !/^[a-zA-Z0-9_-]{1,64}$/.test(session)) throw new Error('会话名限 1–64 个字母、数字、连字符或下划线。');
    const name = command.startsWith('browser_') ? command : `browser_${command}`;
    const args = {};
    if (argv[0]?.startsWith('{')) Object.assign(args, JSON.parse(argv.shift()));
    while (argv.length) {
      const flag = argv.shift();
      if (!flag.startsWith('--') || !argv.length) throw new Error('参数格式：--参数名 值，或传入一个 JSON 对象。');
      const key = flag.slice(2);
      const value = argv.shift();
      args[key] = ['tab', 'dy', 'timeout', 'offset', 'limit'].includes(key) ? Number(value) : value;
    }
    const out = name === 'browser_screenshot' && args.out;
    if (out) delete args.out;
    const result = await request(`cli:${session}`, name, args);
    if (out) {
      await writeFile(out, Buffer.from(result.jpeg, 'base64'), { flag: 'wx' });
      delete result.jpeg;
      result.file = out;
    }
    console.log(JSON.stringify(result, null, 2));
  }
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
