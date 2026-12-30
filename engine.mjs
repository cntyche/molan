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
  if (page.shared) return { tab, ...page.details };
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

  constructor(number, notify) {
    this.number = number;
    this.notify = notify;
  }

  add(page) {
    const id = ++this.counter;
    this.pages.set(id, page);
    this.current = id;
    this.notify();
    return id;
  }

  remove(id) {
    if (!this.pages.delete(id)) return;
    if (this.current === id) this.current = [...this.pages.keys()].at(-1) ?? null;
    this.notify();
  }

  useContext(context) {
    this.context = context;
    context.setDefaultTimeout(6000);
    context.setDefaultNavigationTimeout(15000);
    context.once('close', () => { if (this.context === context) this.context = undefined; });
    context.on('page', page => {
      if (this.pages.size >= maxTabs) {
        void page.close().catch(() => {});
        return;
      }
      const id = this.add(page);
      page.on('close', () => this.remove(id));
      page.on('framenavigated', frame => { if (frame === page.mainFrame()) this.notify(); });
    });
  }

  async list() {
    const entries = [...this.pages];
    const tabs = await Promise.all(entries.map(async ([id, page]) => {
      if (page.shared) await page.run('describe').catch(() => {});
      return describe(id, page);
    }));
    return { current: this.current, tabs: tabs.filter(({ tab }) => this.pages.has(tab)) };
  }

  get(id) {
    const page = this.pages.get(id);
    if (!page || (!page.shared && page.isClosed())) throw new Error('页面不存在。请用 browser_tabs 确认编号。');
    return page;
  }

  async run(name, args, prepare) {
    if (name === 'browser_tabs') return this.list();
    const creating = name === 'browser_open' && !args.tab;
    if (creating && this.pages.size >= maxTabs) throw new Error(`每个会话最多 ${maxTabs} 个标签页，请先关闭空闲页。`);
    const page = creating ? await (await prepare()).newPage() : this.get(args.tab ?? this.current);
    const id = [...this.pages].find(([, value]) => value === page)?.[0];
    if (!id) throw new Error('页面已关闭，请重新打开。');
    this.current = id;
    if (page.shared) {
      if (name === 'browser_close') {
        this.remove(id);
        await page.run('release');
        return this.list();
      }
      return { tab: id, ...await page.run(name, args) };
    }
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

// Isolated tabs use Playwright; explicitly shared tabs are operated by the Edge extension.
export class Engine {
  sessions = new Map();
  counter = 0;
  stopped = false;
  constructor(notify, sharedCommand) {
    this.notify = notify;
    this.sharedCommand = sharedCommand;
  }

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
      this.notify();
    });
    return browser;
  }

  async prepare(key, session) {
    if (session.context) return session.context;
    session.preparing = true;
    this.browser ??= this.launch().catch(error => { this.browser = undefined; throw error; });
    try {
      const browser = await this.browser;
      const context = await browser.newContext({
        viewport, locale: 'zh-CN', acceptDownloads: false,
        permissions: [], serviceWorkers: 'block'
      });
      if (this.sessions.get(key) !== session || this.stopped) {
        await context.close();
        throw new Error('后台会话已停止。');
      }
      session.useContext(context);
      return context;
    } finally {
      session.preparing = false;
    }
  }

  async attach(key, session) {
    if (session.pages.size >= maxTabs) throw new Error(`每个会话最多 ${maxTabs} 个标签页。`);
    const { id, ...details } = await this.sharedCommand('claim');
    if (this.sessions.get(key) !== session || this.stopped) {
      await this.sharedCommand('release', id).catch(() => {});
      throw new Error('后台会话已停止。');
    }
    const page = { shared: true, id, details, run: async (name, args) => {
      const result = await this.sharedCommand(name, id, args);
      if (result?.url) page.details = { title: result.title, url: result.url, shared: true };
      return result;
    } };
    return { tab: session.add(page), ...details };
  }

  unshared(id) {
    for (const session of this.sessions.values()) {
      for (const [tab, page] of session.pages) {
        if (page.shared && page.id === id) session.remove(tab);
      }
    }
  }

  async call(key, name, input) {
    if (this.stopped) throw new Error('后台服务已停止。');
    const args = validate(name, input);
    let session = this.sessions.get(key);
    if (!session) {
      if (name === 'browser_tabs') return { current: null, tabs: [] };
      if (name === 'browser_reset') return { ended: true };
      if (!['browser_open', 'browser_attach'].includes(name)) throw new Error('尚无页面，请用 browser_attach 接入已共享标签，或用 browser_open 打开隔离页。');
      if (this.sessions.size >= maxSessions) throw new Error('后台会话已满，请先结束空闲会话。');
      session = new Session(++this.counter, this.notify);
      this.sessions.set(key, session);
    }
    if (session.pending >= 4) throw new Error('该会话有其他操作正在进行，请稍后再试。');
    session.pending++;
    const task = session.queue.then(async () => {
      if (this.sessions.get(key) !== session) throw new Error('会话已结束。');
      session.lastAction = name.slice('browser_'.length);
      this.notify();
      if (name === 'browser_reset') return this.end(session.number);
      if (name === 'browser_attach') return this.attach(key, session);
      return session.run(name, args, () => this.prepare(key, session));
    }).catch(error => {
      if (session.pending === 1 && !session.pages.size && !session.context && this.sessions.get(key) === session) this.sessions.delete(key);
      throw error;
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
        const url = URL.parse(page.shared ? page.details.url : page.url());
        return { id, host: url?.host || '空白页', shared: page.shared === true };
      })
    }));
  }

  async preview(number, tab) {
    const session = [...this.sessions.values()].find(s => s.number === number);
    if (!session) throw new Error('会话已结束。');
    const page = session.get(tab);
    return page.shared ? (await page.run('browser_screenshot', { quality: 45 })).jpeg : image(page, 45);
  }

  async end(number) {
    const entry = [...this.sessions].find(([, s]) => s.number === number);
    if (entry) {
      this.sessions.delete(entry[0]);
      const session = entry[1];
      await Promise.all([
        session.context?.close().catch(() => {}),
        ...[...session.pages.values()].filter(page => page.shared).map(page => page.run('release').catch(() => {}))
      ]);
      const usesBrowser = [...this.sessions.values()].some(session => session.context || session.preparing);
      if (!usesBrowser && !this.stopped && this.running) {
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
