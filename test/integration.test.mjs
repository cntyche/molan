import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { origin, root } from '../common.mjs';
import { bridge } from './bridge.mjs';

const installed = process.argv.includes('--installed');
const env = { MOLAN_TEST_ID: '.' + randomUUID() };
const exec = promisify(execFile);
async function cli(...args) {
  const { stdout } = await exec(process.execPath, [join(root, 'cli.mjs'), ...args], {
    env: { ...process.env, ...env }, windowsHide: true
  });
  return JSON.parse(stdout);
}

async function withToolbarPopup(context, worker, page, check) {
  await page.bringToFront();
  const cdp = await context.newCDPSession(page);
  const { targetInfos: before } = await cdp.send('Target.getTargets');
  await worker.evaluate(() => chrome.action.openPopup());
  const { targetInfos } = await cdp.send('Target.getTargets');
  const popup = targetInfos.find(target => target.url === origin + 'panel.html' && !before.some(old => old.targetId === target.targetId));
  assert.ok(popup, 'Edge did not open the toolbar popup');
  try {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: popup.targetId, flatten: false });
    await check(async expression => {
      const reply = once(cdp, 'Target.receivedMessageFromTarget', { signal: AbortSignal.timeout(5000) });
      await cdp.send('Target.sendMessageToTarget', {
        sessionId,
        message: JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })
      });
      const [event] = await reply;
      const { result, error } = JSON.parse(event.message);
      assert.equal(error?.message ?? result?.exceptionDetails?.text, undefined);
      return result.result.value;
    });
  } finally {
    await cdp.send('Target.closeTarget', { targetId: popup.targetId }).catch(() => {});
    await cdp.detach();
  }
}

async function extensionIsDebugging(worker, url) {
  return worker.evaluate(async url => {
    const { tabId } = (await chrome.debugger.getTargets()).find(target => target.url === url);
    try {
      await chrome.debugger.sendCommand({ tabId }, 'Page.getFrameTree');
      return true;
    } catch { return false; }
  }, url);
}

test('Edge extension and MCP/CLI operate isolated pages and explicitly shared tabs', { timeout: 90000 }, async t => {
  const cookieName = 'molan-test-session';
  const site = createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>Molan 测试</title>
      ${req.headers.cookie?.includes(cookieName + '=yes') ? '<p>原标签已登录</p>' : ''}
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
  const profile = await mkdtemp(join(tmpdir(), 'opencode', 'Molan-'));
  const edge = await chromium.launchPersistentContext(profile, {
    channel: 'msedge', headless: true, chromiumSandbox: true, viewport: { width: 384, height: 590 },
    env: { ...process.env, ...env },
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`]
  });
  t.after(() => edge.close());
  edge.setDefaultTimeout(8000);
  const panel = await edge.newPage();
  await panel.goto(origin + 'panel.html');
  const worker = edge.serviceWorkers().find(w => w.url() === origin + 'worker.js') ?? await edge.waitForEvent('serviceworker');
  if (!installed) t.after(await bridge(worker, env));
  const mcp = new Client({ name: 'molan-test', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'mcp.mjs')], env });
  await mcp.connect(transport);
  t.after(() => mcp.close());
  assert.equal(mcp.getServerVersion().name, 'Molan');
  const raw = (name, args = {}, id = 'demo') => mcp.callTool({
    name: 'browser_' + name, arguments: args, _meta: { 'ai.opencode/sessionID': id }
  });
  const call = async (...params) => {
    const answer = await raw(...params);
    assert.ok(!answer.isError, answer.content[0].text);
    return answer.content[0].text;
  };
  assert.equal((await mcp.listTools()).tools.length, 16);
  if (!installed) assert.equal((await raw('tabs')).isError, true);
  const help = panel.getByRole('button', { name: '使用帮助' });
  const settings = panel.getByRole('button', { name: '设置', exact: true });
  assert.equal(await panel.locator('#guide').isVisible(), false);
  await help.press('Enter');
  assert.equal(await panel.locator('#guide').isVisible(), true);
  assert.equal(await panel.locator('#home').isVisible(), false);
  await settings.click();
  assert.equal(await panel.locator('#guide').isVisible(), false);
  assert.equal(await panel.locator('#start-setup').isVisible(), true);
  await panel.keyboard.press('Escape');
  assert.equal(await settings.evaluate(el => el === document.activeElement), true);
  await panel.locator('#toggle').click();
  await panel.locator('#sharing:visible, #message:visible').first().waitFor();
  assert.equal(await panel.locator('#status').textContent(), '已连接', await panel.locator('#message').innerText());
  assert.equal(JSON.parse(await call('status')).phase, 'idle');
  assert.equal(await panel.locator('#setup').isVisible(), false);
  assert.equal(await panel.locator('#share-note').isVisible(), false);
  await settings.click();
  await panel.locator('#setup').waitFor();
  assert.equal(await panel.locator('#client option').count(), 4);
  assert.deepEqual(JSON.parse(await panel.locator('#config').inputValue()).mcpServers, {
    Molan: { command: process.execPath, args: [join(root, 'mcp.mjs')] }
  });
  const viewConfig = panel.locator('#view-config');
  assert.equal(await panel.locator('#config').isVisible(), false);
  await viewConfig.press('Enter');
  assert.equal(await viewConfig.getAttribute('aria-expanded'), 'true');
  assert.equal(await panel.locator('#config').isVisible(), true);
  await panel.locator('#client').selectOption('CLI');
  assert.equal(await panel.locator('#copy').innerText(), '复制命令');
  assert.match(await panel.locator('#config').inputValue(), /cli\.mjs" list$/);
  await panel.setViewportSize({ width: 320, height: 510 });
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await viewConfig.press('Space');
  assert.equal(await viewConfig.getAttribute('aria-expanded'), 'false');
  await panel.setViewportSize({ width: 384, height: 590 });
  await panel.locator('#show-stats').uncheck();
  await panel.locator('#show-action').check();
  await panel.locator('#back').click();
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
  await panel.locator('#tasks').waitFor();
  assert.equal(await panel.locator('#summary').isVisible(), false);
  assert.match(await panel.locator('.task small').innerText(), /上次操作|正在执行/);
  await settings.click();
  assert.equal(await panel.locator('#client').inputValue(), 'CLI');
  await panel.locator('#show-stats').check();
  await panel.locator('#show-action').uncheck();
  await settings.click();
  await panel.getByRole('button', { name: '预览' }).click();
  await panel.locator('#shot:visible').waitFor();
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await panel.locator('#refresh').click();
  await panel.locator('#shot:visible').waitFor();
  await panel.locator('#hide').press('Enter');
  assert.equal(await panel.getByRole('button', { name: '预览' }).evaluate(el => document.activeElement === el), true);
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

  const existing = await edge.newPage();
  await edge.addCookies([{ name: cookieName, value: 'yes', url, httpOnly: true }]);
  await existing.goto(url);
  await existing.locator('#city').fill('原标签草稿');
  await existing.evaluate(() => {
    sessionStorage.setItem('live', '原标签会话');
    document.querySelector('#out').textContent = sessionStorage.getItem('live');
  });
  assert.equal((await raw('attach')).isError, true);
  await worker.evaluate(() => {
    const attach = chrome.debugger.attach.bind(chrome.debugger);
    self.attachCount = 0;
    chrome.debugger.attach = (...args) => { self.attachCount++; return attach(...args); };
  });
  async function offerExistingTab() {
    await existing.bringToFront();
    // The test panel is an ordinary extension page, not the browser action popup.
    await panel.locator('#share').evaluate(button => button.click());
    await panel.locator('#cancel-share:visible, #share-error:visible').first().waitFor();
    assert.equal(await panel.locator('#cancel-share').isVisible(), true, await panel.locator('#share-error').textContent());
  }
  await withToolbarPopup(edge, worker, existing, async evaluate => {
    // Wait for the native popup's panel port as the browser loads it asynchronously.
    await evaluate(`new Promise(resolve => {
      const timer = setInterval(() => {
        if (!document.querySelector('#sharing')?.hidden && document.querySelector('#share')?.onclick) {
          clearInterval(timer);
          document.querySelector('#share').click();
          resolve();
        }
      }, 20);
    })`);
    await panel.getByText(/已准备共享/).waitFor();
    assert.match(await evaluate("document.querySelector('#share-note').textContent"), /已准备共享/);
    assert.equal(await worker.evaluate(() => self.attachCount), 0);
    assert.equal(JSON.parse(await call('status')).phase, 'ready');
  });
  await panel.reload();
  await panel.getByText(/已准备共享/).waitFor();
  // Switching away after offering must not change the tab the Agent receives.
  const unrelated = await edge.newPage();
  await unrelated.goto(url + 'unrelated');
  await unrelated.bringToFront();
  const shared = JSON.parse(await call('attach'));
  assert.equal(JSON.parse(await call('status')).phase, 'attached');
  assert.equal(await worker.evaluate(() => self.attachCount), 1);
  const tab = shared.tab;
  assert.equal(shared.url, url);
  assert.equal(shared.shared, true);
  assert.deepEqual(JSON.parse(await call('tabs', {}, 'other')).tabs, []);
  assert.equal((await raw('attach', {}, 'other')).isError, true);
  assert.equal((await raw('snapshot', { tab }, 'other')).isError, true);
  const liveTree = await call('snapshot', { tab });
  assert.match(liveTree, /原标签已登录/);
  assert.match(liveTree, /原标签会话/);
  assert.match(liveTree, /原标签草稿/);
  const liveRef = liveTree.match(/textbox "城市".*?ref=(e\d+)/)?.[1];
  assert.ok(liveRef, liveTree);
  await call('fill', { tab, target: liveRef, text: '共享后修改' });
  await call('select', { tab, target: 'css:#mode', value: 'walk' });
  await call('click', { tab, target: 'text:确认' });
  await call('wait', { tab, text: '共享后修改 walk' });
  assert.equal(await existing.locator('#out').textContent(), '共享后修改 walk');
  assert.equal(await existing.evaluate(() => sessionStorage.getItem('live')), '原标签会话');
  assert.equal((await raw('screenshot', { tab })).content[1]?.mimeType, 'image/jpeg');
  assert.equal((await raw('open', { tab, url: url.replace('127.0.0.1', 'localhost') })).isError, true);
  await call('close', { tab });
  assert.equal(existing.isClosed(), false);
  assert.equal((await raw('snapshot', { tab })).isError, true);

  await offerExistingTab();
  await withToolbarPopup(edge, worker, unrelated, async evaluate => {
    const note = await evaluate(`new Promise(resolve => {
      const timer = setInterval(() => {
        const note = document.querySelector('#share-note')?.textContent;
        if (note?.includes('已准备共享')) {
          clearInterval(timer);
          resolve(note);
        }
      }, 20);
    })`);
    assert.match(note, /已准备共享/);
    assert.equal(await evaluate(`(() => {
      const share = document.querySelector('#share');
      if (share.hidden || share.disabled) return false;
      share.click();
      return true;
    })()`), true, 'The second tab must be shareable while the first tab is waiting');
    await evaluate(`new Promise(resolve => {
      const timer = setInterval(() => {
        const share = document.querySelector('#share');
        if (share?.hidden && !document.querySelector('#cancel-share')?.hidden) {
          clearInterval(timer);
          resolve();
        }
      }, 20);
    })`);
  });
  const replacement = JSON.parse(await call('attach'));
  assert.equal(replacement.url, unrelated.url());
  await call('close', { tab: replacement.tab });
  assert.equal(existing.isClosed(), false);
  assert.equal(unrelated.isClosed(), false);

  await offerExistingTab();
  await call('attach');
  await call('reset');
  assert.equal(existing.isClosed(), false);
  assert.equal(await existing.locator('#city').inputValue(), '共享后修改');
  await offerExistingTab();
  await existing.goto(url.replace('127.0.0.1', 'localhost'));
  assert.equal((await raw('attach')).isError, true);
  await panel.getByText(/离开授权的网站/).waitFor();
  assert.equal(JSON.parse(await call('status')).phase, 'error');
  await existing.goto(url);
  await worker.evaluate(() => {
    self.originalTargets = chrome.debugger.getTargets;
    chrome.debugger.getTargets = () => new Promise(() => {});
  });
  await existing.bringToFront();
  await panel.locator('#share').evaluate(button => button.click());
  await panel.getByText(/Edge 未及时返回网页信息/).waitFor();
  assert.equal(await panel.locator('#share').isEnabled(), true);
  assert.equal(JSON.parse(await call('status')).phase, 'error');
  await worker.evaluate(() => { chrome.debugger.getTargets = self.originalTargets; });
  await offerExistingTab();
  const navigation = JSON.parse(await call('attach'));
  await call('open', { tab: navigation.tab, url: url + 'shared-second' });
  assert.equal(existing.url(), url + 'shared-second');
  await call('back', { tab: navigation.tab });
  assert.equal(existing.url(), url);
  await existing.goto(url.replace('127.0.0.1', 'localhost'));
  await panel.locator('#tasks').getByText(/0 页/).waitFor();
  assert.deepEqual(JSON.parse(await call('tabs')).tabs, []);
  assert.equal((await raw('snapshot', { tab: navigation.tab })).isError, true);
  await existing.goto(url);
  await offerExistingTab();
  await call('attach');
  const isolated = JSON.parse(await call('open', { url }));
  assert.doesNotMatch(await call('snapshot', { tab: isolated.tab }), /原标签已登录/);
  await panel.locator('#toggle').click();
  await panel.getByText('未开启', { exact: true }).waitFor();
  assert.equal((await raw('tabs')).isError, true);
  assert.equal(existing.isClosed(), false);
  assert.equal(await extensionIsDebugging(worker, url), false);
});
