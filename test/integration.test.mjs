import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { origin, root } from '../common.mjs';
import { bridge } from './bridge.mjs';

const installed = process.argv.includes('--installed');
const env = installed ? {} : { EDGE_QUIET_TEST_ID: '.' + randomUUID() };
const exec = promisify(execFile);
async function cli(...args) {
  const { stdout } = await exec(process.execPath, [join(root, 'cli.mjs'), ...args], {
    env: { ...process.env, ...env }, windowsHide: true
  });
  return JSON.parse(stdout);
}

test('Edge extension ➜ native host ⇄ MCP + CLI ⇄ independent headless Edge', { timeout: 60000 }, async t => {
  const site = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>Quiet 测试</title>
      <label>城市<input id="city"></label>
      <select aria-label="出行" id="mode"><option value="bike">骑行</option><option value="walk">步行</option></select>
      <button onclick="out.textContent=city.value+' '+mode.value;localStorage.last=city.value">确认</button>
      <output id="out"></output><a target="_blank" href="/child">新页面</a>
      <script>out.textContent=localStorage.last||'空白会话'</script>
      <button style="position:fixed;top:300px;left:400px;width:100px;height:60px" onclick="out.textContent='坐标成功'">坐标</button>
      <div style="height:2000px"></div><p>底部</p>`);
  });
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  t.after(() => site.close());
  const url = `http://127.0.0.1:${site.address().port}/`;
  const dir = join(root, 'extension');
  const profile = join(tmpdir(), 'opencode', 'edge-quiet-ui-test');
  const edge = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: true, chromiumSandbox: true, viewport: { width: 384, height: 590 },
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`]
  });
  t.after(() => edge.close());
  edge.setDefaultTimeout(8000);
  const panel = await edge.newPage();
  await panel.goto(origin + 'panel.html');
  const worker = edge.serviceWorkers().find(w => w.url() === origin + 'worker.js') ?? await edge.waitForEvent('serviceworker');
  if (!installed) t.after(await bridge(worker, env));
  const mcp = new Client({ name: 'quiet-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'mcp.mjs')], env });
  await mcp.connect(transport);
  t.after(() => mcp.close());
  const raw = (name, args = {}, id = 'demo') => mcp.callTool({
    name: 'browser_' + name, arguments: args, _meta: { 'ai.opencode/sessionID': id }
  });
  const call = async (...params) => {
    const answer = await raw(...params);
    assert.ok(!answer.isError, answer.content[0].text);
    return answer.content[0].text;
  };
  assert.equal((await mcp.listTools()).tools.length, 14);
  if (!installed) assert.equal((await raw('tabs')).isError, true);
  await panel.locator('#toggle').click();
  await panel.locator('#setup:visible, #message:visible').first().waitFor();
  assert.equal(await panel.locator('#status').textContent(), '已连接', await panel.locator('#message').innerText());
  assert.equal(await panel.locator('#client option').count(), 4);
  assert.equal(JSON.parse(await panel.locator('#config').inputValue()).mcpServers.edge_quiet.args[0], join(root, 'mcp.mjs'));
  assert.equal((await raw('open', { url: 'file:///example' })).isError, true);
  assert.equal(JSON.parse(await call('open', { url })).tab, 1);
  const tree = await call('snapshot');
  const ref = tree.match(/textbox "城市".*?ref=(e\d+)/)?.[1];
  assert.ok(ref, tree);
  await call('fill', { target: ref, text: '杭州' });
  await call('press', { key: 'Tab' });
  await call('select', { target: 'css:#mode', value: 'walk' });
  await call('hover', { target: 'text:确认' });
  await call('click', { target: 'text:确认' });
  await call('wait', { text: '杭州 walk' });
  assert.match(await call('snapshot'), /杭州 walk/);
  const shot = await raw('screenshot');
  assert.equal(shot.content[1]?.mimeType, 'image/jpeg');
  assert.ok(shot.content[1].data.length > 1000);
  await call('click', { target: 'point:430,320' });
  await call('wait', { text: '坐标成功' });
  await panel.reload();
  await panel.locator('#setup').waitFor();
  await panel.getByRole('button', { name: '预览' }).click();
  await panel.locator('#shot:visible').waitFor();
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await panel.locator('#hide').click();
  await call('scroll', { dy: 650 });
  await call('click', { target: 'text:新页面' });
  await panel.getByText(/2 页/).waitFor();
  assert.equal(JSON.parse(await call('tabs')).tabs.length, 2);
  await call('close', { tab: 2 });
  await call('open', { tab: 1, url: url + 'second' });
  assert.equal(JSON.parse(await call('back')).url, url);
  assert.deepEqual(JSON.parse(await call('tabs', {}, 'other')).tabs, []);
  const cliOpen = await cli('--session', 'separate', 'open', '--url', url);
  assert.equal(cliOpen.tab, 1);
  assert.match((await cli('--session', 'separate', 'snapshot')).snapshot, /空白会话/);
  await cli('--session', 'separate', 'reset');
  await panel.getByText('1 个会话 · 1 个页面').waitFor();
  await panel.getByRole('button', { name: '结束', exact: true }).click();
  await panel.getByText('等待 Agent 接入').waitFor();
  assert.equal(JSON.parse(await call('tabs')).current, null);
  await call('open', { url });
  await panel.locator('#toggle').click();
  await panel.getByText('未开启', { exact: true }).waitFor();
  assert.equal((await raw('tabs')).isError, true);
});
