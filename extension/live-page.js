const keys = {
  Enter: ['Enter', 'Enter', 13], Tab: ['Tab', 'Tab', 9], 'Shift+Tab': ['Tab', 'Tab', 9, 8],
  ArrowDown: ['ArrowDown', 'ArrowDown', 40], ArrowUp: ['ArrowUp', 'ArrowUp', 38],
  ArrowLeft: ['ArrowLeft', 'ArrowLeft', 37], ArrowRight: ['ArrowRight', 'ArrowRight', 39],
  Escape: ['Escape', 'Escape', 27], Space: [' ', 'Space', 32], Backspace: ['Backspace', 'Backspace', 8],
  Delete: ['Delete', 'Delete', 46], Home: ['Home', 'Home', 36], End: ['End', 'End', 35],
  PageUp: ['PageUp', 'PageUp', 33], PageDown: ['PageDown', 'PageDown', 34], 'Control+a': ['a', 'KeyA', 65, 2]
};

// Runs in the extension's isolated world in the authorized document. Arguments are data.
function inspect(origin, action, target, value) {
  if (location.origin !== origin) throw new Error('已离开授权的网站，请重新共享。');
  if (action === 'describe') {
    return { title: document.title.slice(0, 300), url: location.href.slice(0, 4096), width: innerWidth, height: innerHeight };
  }
  let node = this instanceof Element ? this : this?.parentElement;
  if (typeof target === 'string' && target.startsWith('css:')) node = document.querySelector(target.slice(4));
  if (typeof target === 'string' && target.startsWith('text:')) {
    const text = target.slice(5).trim().replace(/\s+/g, ' ');
    const matches = [...document.querySelectorAll('body *')].filter(element => {
      if (!element.getClientRects().length) return false;
      return element.textContent.trim().replace(/\s+/g, ' ') === text;
    });
    node = matches.find(element => !matches.some(other => element !== other && element.contains(other)));
  }
  const visible = element => element?.isConnected && element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  if (action === 'wait') {
    if (!target && !value) return document.readyState !== 'loading';
    const scope = target ? node : document.body;
    return visible(scope) && (!value || (scope.innerText ?? scope.textContent ?? '').includes(value));
  }
  if (!visible(node)) throw new Error('未找到可见的元素，请重新获取快照。');

  if (action === 'point') {
    node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const rect = node.getBoundingClientRect();
    const left = Math.max(0, rect.left);
    const top = Math.max(0, rect.top);
    const right = Math.min(innerWidth, rect.right);
    const bottom = Math.min(innerHeight, rect.bottom);
    if (right <= left || bottom <= top) throw new Error('元素不在网页的可视范围内。');
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    const root = node.getRootNode();
    if (!node.contains(root.elementFromPoint(x, y))) throw new Error('元素被其他内容盖住，请重新获取快照。');
    return { x, y };
  }
  if (action === 'focus') {
    node.focus();
    return;
  }
  if (action === 'fill' && node.isContentEditable) {
    node.focus();
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = node.getRootNode().getSelection?.() ?? window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return { editable: true };
  }
  let prototype;
  if (action === 'select' && node instanceof HTMLSelectElement) {
    if (![...node.options].some(option => option.value === value && !option.matches(':disabled'))) {
      throw new Error('没有找到可选的下拉选项。');
    }
    prototype = HTMLSelectElement.prototype;
  }
  if (action === 'fill' && !node.readOnly) {
    if (node instanceof HTMLTextAreaElement) prototype = HTMLTextAreaElement.prototype;
    if (node instanceof HTMLInputElement && /^(text|search|email|url|tel|number|date|datetime-local|month|range|time|week|color)$/.test(node.type)) {
      prototype = HTMLInputElement.prototype;
    }
  }
  if (!prototype || node.matches(':disabled')) throw new Error('该元素不支持此项输入操作。');
  if (action === 'fill') node.focus();
  Object.getOwnPropertyDescriptor(prototype, 'value').set.call(node, value);
  node.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  node.dispatchEvent(new Event('change', { bubbles: true }));
}

function description(details) {
  return { url: details.url, title: details.title, shared: true };
}

export class LivePage {
  refs = new Map();
  counter = 0;

  constructor(tabId, origin, id) {
    this.debuggee = { tabId };
    this.origin = origin;
    this.id = id;
  }

  send(method, params = {}) {
    if (this.closed) throw new Error('共享已结束，请在 Edge 扩展重新共享该页。');
    return chrome.debugger.sendCommand(this.debuggee, method, params);
  }

  async document() {
    const { frameTree: { frame } } = await this.send('Page.getFrameTree');
    if (new URL(frame.url).origin !== this.origin) throw new Error('已离开授权的网站，请重新共享。');
    const { executionContextId } = await this.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: 'edge-quiet' });
    if (this.context !== executionContextId) this.refs.clear();
    this.context = executionContextId;
    return { frameId: frame.id, loaderId: frame.loaderId, executionContextId };
  }

  async inspect(executionContextId, action, target, value) {
    let objectId;
    if (/^e\d+$/.test(target ?? '')) {
      const backendNodeId = this.refs.get(target);
      if (!backendNodeId) throw new Error('这个 ref 已失效，请重新获取快照。');
      const { object } = await this.send('DOM.resolveNode', { backendNodeId, executionContextId });
      objectId = object?.objectId;
      if (!objectId) throw new Error('这个 ref 已失效，请重新获取快照。');
    } else if (target && !/^(css:|text:)/.test(target)) {
      throw new Error('请使用最近快照中的 ref、css:选择器 或 text:完整文字。');
    }
    try {
      const result = await this.send('Runtime.callFunctionOn', {
        functionDeclaration: inspect.toString(),
        arguments: [this.origin, action, target ?? null, value ?? null].map(value => ({ value })),
        returnByValue: true, ...(objectId ? { objectId } : { executionContextId })
      });
      if (result.exceptionDetails) throw new Error((result.exceptionDetails.exception?.description ?? '页面操作失败').split('\n')[0]);
      return result.result.value;
    } finally {
      if (objectId && !this.closed) void this.send('Runtime.releaseObject', { objectId }).catch(() => {});
    }
  }

  async describe() {
    const { executionContextId } = await this.document();
    return description(await this.inspect(executionContextId, 'describe'));
  }

  async waitForNavigation({ loaderId, historyIndex }) {
    const deadline = Date.now() + 15000;
    do {
      const current = await this.document();
      const index = historyIndex == null ? null : (await this.send('Page.getNavigationHistory')).currentIndex;
      if ((!loaderId || current.loaderId === loaderId) && (historyIndex == null || index === historyIndex)) {
        const ready = await this.inspect(current.executionContextId, 'wait');
        if (ready) return this.describe();
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    throw new Error('等待共享标签导航超时，请先检查 Edge 中的页面状态。');
  }

  async snapshot(frameId, { offset = 0, limit = 14000 }) {
    const { nodes } = await this.send('Accessibility.getFullAXTree', { frameId });
    const byId = new Map(nodes.map(node => [node.nodeId, node]));
    const refs = new Map();
    const existing = new Map([...this.refs].map(([ref, backendId]) => [backendId, ref]));
    const lines = [];
    const stack = nodes.length ? [[nodes[0], 0]] : [];
    while (stack.length) {
      const [node, depth] = stack.pop();
      const role = node.role?.value;
      const name = node.name?.value;
      const value = node.value?.value;
      const shown = !node.ignored && !['none', 'InlineTextBox', 'generic'].includes(role);
      if (shown) {
        const backendId = node.backendDOMNodeId;
        const ref = backendId && !['StaticText', 'RootWebArea'].includes(role)
          ? existing.get(backendId) ?? `e${++this.counter}` : null;
        if (ref) refs.set(ref, backendId);
        const label = `${role}${name ? ` ${JSON.stringify(name)}` : ''}${ref ? ` [ref=${ref}]` : ''}`;
        lines.push(`${'  '.repeat(Math.min(depth, 20))}- ${label}${value != null && value !== '' ? `: ${JSON.stringify(value)}` : ''}`);
      }
      for (const id of [...(node.childIds ?? [])].reverse()) {
        if (byId.has(id)) stack.push([byId.get(id), shown ? depth + 1 : depth]);
      }
    }
    this.refs = refs;
    const tree = lines.join('\n');
    const end = offset + limit;
    return { snapshot: tree.slice(offset, end), nextOffset: end < tree.length ? end : null };
  }

  async screenshot({ width, height }, quality) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'jpeg', quality, fromSurface: true });
    const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
    try {
      if (bitmap.width === width && bitmap.height === height && data.length < 900000) return { width, height, jpeg: data };
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: quality / 100 });
      if (blob.size > 660000) throw new Error('网页截图过大，请缩小 Edge 窗口后再截图。');
      const jpeg = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return { width, height, jpeg };
    } finally {
      bitmap.close();
    }
  }

  async press(name) {
    const [key, code, windowsVirtualKeyCode, modifiers = 0] = keys[name];
    const text = name === 'Space' ? ' ' : name === 'Enter' ? '\r' : '';
    const options = { key, code, windowsVirtualKeyCode, modifiers };
    await this.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...options, ...(text ? { text } : {}) });
    await this.send('Input.dispatchKeyEvent', { type: 'keyUp', ...options });
  }

  async run(name, args) {
    const { frameId, executionContextId } = await this.document();
    const inspect = (action, target, value) => this.inspect(executionContextId, action, target, value);
    const details = await inspect('describe');
    const target = args.target;
    switch (name) {
      case 'describe': return description(details);
      case 'browser_snapshot': return { ...description(details), ...await this.snapshot(frameId, args) };
      case 'browser_screenshot': return { ...description(details), ...await this.screenshot(details, args.quality ?? 80) };
      case 'browser_click': case 'browser_hover': case 'browser_scroll': {
        const point = /^point:(\d{1,4}),(\d{1,4})$/.exec(target ?? '');
        const position = point ? { x: Number(point[1]), y: Number(point[2]) } : target ? await inspect('point', target) :
          { x: Math.floor(details.width / 2), y: Math.floor(details.height / 2) };
        if (position.x >= details.width || position.y >= details.height) throw new Error('坐标超出当前网页可视区域。');
        const mouse = (type, extra = {}) => this.send('Input.dispatchMouseEvent', { type, ...position, ...extra });
        if (name === 'browser_scroll') await mouse('mouseWheel', { deltaX: 0, deltaY: args.dy });
        else if (name === 'browser_hover') await mouse('mouseMoved');
        else {
          await mouse('mousePressed', { button: 'left', buttons: 1, clickCount: 1 });
          await mouse('mouseReleased', { button: 'left', clickCount: 1 });
        }
        return description(details);
      }
      case 'browser_fill':
        if ((await inspect('fill', target, args.text))?.editable) {
          if (args.text) await this.send('Input.insertText', { text: args.text });
          else await this.press('Backspace');
        }
        break;
      case 'browser_select': await inspect('select', target, args.value); break;
      case 'browser_press':
        if (target) await inspect('focus', target);
        await this.press(args.key);
        break;
      case 'browser_wait': {
        const deadline = Date.now() + (args.timeout ?? 8000);
        do {
          const { executionContextId: context } = await this.document();
          if (await this.inspect(context, 'wait', target, args.text)) return this.describe();
          await new Promise(resolve => setTimeout(resolve, 100));
        } while (Date.now() < deadline);
        throw new Error('等待网页内容超时。');
      }
      case 'browser_open': {
        if (new URL(args.url).origin !== this.origin) throw new Error('共享标签只允许在原网站内导航。');
        const { errorText, loaderId } = await this.send('Page.navigate', { url: args.url });
        if (errorText) throw new Error(errorText);
        return this.waitForNavigation({ loaderId });
      }
      case 'browser_back': {
        const { currentIndex, entries } = await this.send('Page.getNavigationHistory');
        const previous = entries[currentIndex - 1];
        if (!previous) break;
        if (new URL(previous.url).origin !== this.origin) throw new Error('共享标签只允许返回原网站内的页面。');
        await this.send('Page.navigateToHistoryEntry', { entryId: previous.id });
        return this.waitForNavigation({ historyIndex: currentIndex - 1 });
      }
      default: throw new Error('未知的共享标签操作。');
    }
    return description(details);
  }
}
