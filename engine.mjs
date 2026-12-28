import { chromium } from 'playwright-core';
import { validate } from './actions.mjs';

const maxTabs = 12;
const maxSessions = 8;
const viewport = { width: 1280, height: 800 };

function locate(page, target) {
  if (/^(?:f\d+)?e\d+$/.test(target)) return page.getByRef(target);
  if (target.startsWith('css:')) return page.locator('css=' + target.slice(4));
  if (target.startsWith('text:')) return page.getByText(target.slice(5), { exact: true });
  throw new Error('请使用快照中的 ref（如 e5）、css:选择器 或 text:完整文字');
}

function pointerTarget(page, target) {
  const match = /^point:(\d{1,4}),(\d{1,4})$/.exec(target);
  if (!match) return locate(page, target);
  const [x, y] = match.slice(1).map(Number);
  if (x >= viewport.width || y >= viewport.height) throw new Error('坐标超出 1280 × 800 的网页可视区域。');
  return { click: () => page.mouse.click(x, y), hover: () => page.mouse.move(x, y) };
}

async function describe(tab, page) {
  return { tab, title: (await page.title().catch(() => '')).slice(0, 300), url: page.url().slice(0, 4096) };
}

async function image(page, quality) {
  const data = await page.screenshot({ type: 'jpeg', quality, timeout: 6000, scale: 'css' });
  return data.toString('base64');
}

class Session {
  pages = new Map();
  current = null;
  last = Date.now();
  lastAction = '';
  queue = Promise.resolve();
  pending = 0;
  counter = 0;

  constructor(number, context, notify) {
    this.number = number;
    this.context = context;
    context.setDefaultTimeout(6000);
    context.setDefaultNavigationTimeout(15000);
    context.on('page', page => {
      if (this.pages.size >= maxTabs) {
        void page.close().catch(() => {});
        return;
      }
      const id = ++this.counter;
      this.pages.set(id, page);
      this.current = id;
      page.on('close', () => {
        this.pages.delete(id);
        if (this.current === id) this.current = [...this.pages.keys()].at(-1) ?? null;
        notify();
      });
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) notify(); });
      notify();
    });
  }

  async list() {
    const tabs = await Promise.all([...this.pages].map(([id, page]) => describe(id, page)));
    return { current: this.current, tabs };
  }

  get(id) {
    const page = this.pages.get(id);
    if (!page || page.isClosed()) throw new Error('后台页不存在。请用 browser_tabs 确认编号，或 browser_open 新建页面。');
    return page;
  }

  async run(name, args) {
    if (name === 'browser_tabs') return this.list();
    const creating = name === 'browser_open' && !args.tab;
    if (creating && this.pages.size >= maxTabs) throw new Error(`每个会话最多 ${maxTabs} 个标签页，请先关闭空闲页。`);
    const page = creating ? await this.context.newPage() : this.get(args.tab ?? this.current);
    const id = [...this.pages].find(([, value]) => value === page)?.[0];
    if (!id) throw new Error('页面已关闭，请重新打开。');
    this.current = id;
    const lookup = ['browser_click', 'browser_hover', 'browser_scroll'].includes(name) ? pointerTarget : locate;
    const element = args.target && lookup(page, args.target);
    switch (name) {
      case 'browser_open':
        try {
          const response = await page.goto(args.url, { waitUntil: 'domcontentloaded' });
          return { ...await describe(id, page), status: response?.status() };
        } catch (error) {
          if (creating) await page.close().catch(() => {});
          throw error;
        }
      case 'browser_snapshot': {
        const tree = await page.ariaSnapshot({ mode: 'ai', timeout: 6000 });
        const start = args.offset ?? 0;
        const end = start + (args.limit ?? 14000);
        return { ...await describe(id, page), snapshot: tree.slice(start, end), nextOffset: end < tree.length ? end : null };
      }
      case 'browser_screenshot': return { ...await describe(id, page), ...viewport, jpeg: await image(page, 80) };
      case 'browser_click': await element.click(); break;
      case 'browser_hover': await element.hover(); break;
      case 'browser_fill': await element.fill(args.text); break;
      case 'browser_select': await element.selectOption({ value: args.value }); break;
      case 'browser_press':
        if (element) await element.press(args.key);
        else await page.keyboard.press(args.key);
        break;
      case 'browser_scroll':
        if (element) await element.hover();
        else await page.mouse.move(640, 400);
        await page.mouse.wheel(0, args.dy);
        break;
      case 'browser_wait': {
        const timeout = args.timeout ?? 8000;
        if (args.text) await (element ?? page).getByText(args.text).first().waitFor({ state: 'visible', timeout });
        else if (element) await element.waitFor({ state: 'visible', timeout });
        else await page.waitForLoadState('domcontentloaded', { timeout });
        break;
      }
      case 'browser_back': await page.goBack({ waitUntil: 'domcontentloaded' }); break;
      case 'browser_close':
        await page.close();
        return this.list();
      default: throw new Error('未知操作');
    }
    if (page.isClosed()) return this.list();
    return { ...await describe(id, page), current: this.current };
  }
}

// One browser process, separate in-memory browser contexts. Never attach to the desktop browser.
export class Engine {
  sessions = new Map();
  counter = 0;
  stopped = false;
  creating = new Map();

  constructor(notify = () => {}) { this.notify = notify; }

  async launch() {
    const browser = await chromium.launch({
      channel: 'msedge', headless: true, chromiumSandbox: true, timeout: 15000,
      args: ['--mute-audio', '--disable-notifications']
    });
    this.running = browser;
    browser.once('disconnected', () => {
      if (this.running !== browser) return;
      this.running = undefined;
      this.browser = undefined;
      this.sessions.clear();
      this.notify();
    });
    return browser;
  }

  async create(key) {
    if (this.sessions.size + this.creating.size >= maxSessions) throw new Error('后台会话已满，请先结束空闲会话。');
    this.browser ??= this.launch().catch(error => { this.browser = undefined; throw error; });
    const browser = await this.browser;
    const context = await browser.newContext({
      viewport, locale: 'zh-CN', acceptDownloads: false,
      permissions: [], serviceWorkers: 'block'
    });
    if (this.stopped) {
      await context.close();
      throw new Error('后台服务已停止。');
    }
    const session = new Session(++this.counter, context, this.notify);
    this.sessions.set(key, session);
    return session;
  }

  async call(key, name, input) {
    if (this.stopped) throw new Error('后台服务已停止。');
    const args = validate(name, input);
    let session = this.sessions.get(key);
    if (!session && !this.creating.has(key)) {
      if (name === 'browser_tabs') return { current: null, tabs: [] };
      if (name === 'browser_reset') return { ended: true };
      if (name !== 'browser_open') throw new Error('尚无后台页，请先用 browser_open 打开网址。');
      this.creating.set(key, this.create(key).finally(() => this.creating.delete(key)));
    }
    session ??= await this.creating.get(key);
    if (session.pending >= 4) throw new Error('该会话有其他操作正在进行，请稍后再试。');
    session.pending++;
    const task = session.queue.then(async () => {
      if (this.sessions.get(key) !== session) throw new Error('会话已结束。');
      session.lastAction = name.slice('browser_'.length);
      this.notify();
      if (name === 'browser_reset') return this.end(session.number);
      return session.run(name, args);
    }).finally(() => {
      session.last = Date.now();
      session.pending--;
      this.notify();
    });
    session.queue = task.catch(() => {});
    return task;
  }

  summary() {
    return [...this.sessions.values()].map(session => ({
      number: session.number, active: session.current, action: session.lastAction, busy: session.pending > 0,
      tabs: [...session.pages].map(([id, page]) => {
        const url = URL.parse(page.url());
        return { id, host: url?.host || '空白页' };
      })
    }));
  }

  async preview(number, tab) {
    const session = [...this.sessions.values()].find(s => s.number === number);
    if (!session) throw new Error('会话已结束。');
    return image(session.get(tab), 45);
  }

  async end(number) {
    const entry = [...this.sessions].find(([, s]) => s.number === number);
    if (entry) {
      this.sessions.delete(entry[0]);
      await entry[1].context.close().catch(() => {});
      if (!this.sessions.size && !this.creating.size && !this.stopped && this.running) {
        const browser = this.running;
        this.running = undefined;
        this.browser = undefined;
        await browser.close().catch(() => {});
      }
      this.notify();
    }
    return { ended: true };
  }

  async stop() {
    this.stopped = true;
    const browser = await this.browser?.catch(() => null);
    await browser?.close().catch(() => {});
    this.sessions.clear();
  }
}
