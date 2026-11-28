// 断线遮罩 / 自动重连的前端逻辑测试。
// 用假 WebSocket + 真定时器跑真实 app.js：断线后多久糊屏、按钮点了是不是立刻连、
// 连上以后遮罩有没有收掉、被顶号时文案对不对。
const fs = require('fs');
const vm = require('vm');

const appPath = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class ClassList {
  constructor(el) { this.el = el; }
  add(...c) { c.forEach((x) => this.el._cls.add(x)); }
  remove(...c) { c.forEach((x) => this.el._cls.delete(x)); }
  contains(c) { return this.el._cls.has(c); }
  toggle(c, on) {
    const has = this.el._cls.has(c);
    const next = on === undefined ? !has : !!on;
    if (next) this.el._cls.add(c); else this.el._cls.delete(c);
    return next;
  }
}

class El {
  constructor(tag = 'div') {
    this.tagName = (tag || 'div').toUpperCase();
    this.children = [];
    this.dataset = {};
    this.style = {};
    this._cls = new Set();
    this._html = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.checked = false;
    this.textContent = '';
    this._listeners = {};
  }
  get classList() { return new ClassList(this); }
  set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get className() { return [...this._cls].join(' '); }
  set innerHTML(v) { this._html = v; if (!v) this.children = []; }
  get innerHTML() { return this._html; }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener() {}
  setAttribute() {}
  setPointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  fire(type, ev) { (this._listeners[type] || []).forEach((fn) => fn(ev || {})); }
}

function makeStorage() {
  const d = new Map();
  return {
    getItem: (k) => (d.has(k) ? d.get(k) : null),
    setItem: (k, v) => d.set(k, String(v)),
    removeItem: (k) => d.delete(k),
  };
}

class FakeWS {
  static all = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0; // CONNECTING
    this.sent = [];
    FakeWS.all.push(this);
  }
  send(data) { this.sent.push(data); }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    if (this.onclose) this.onclose();
  }
  // 测试辅助
  open() { this.readyState = 1; if (this.onopen) this.onopen(); }
  die() { this.readyState = 3; if (this.onclose) this.onclose(); }
}

const els = new Map();
const doc = {
  visibilityState: 'visible',
  getElementById: (id) => { if (!els.has(id)) els.set(id, new El()); return els.get(id); },
  createElement: (tag) => new El(tag),
  querySelector: () => null,
  querySelectorAll: () => [],
  elementFromPoint: () => null,
  addEventListener: () => {},
};

const sandbox = {
  document: doc,
  location: { href: 'http://127.0.0.1:28082/' },
  sessionStorage: makeStorage(),
  localStorage: makeStorage(),
  fetch: () => Promise.reject(new Error('offline (stub)')),
  WebSocket: FakeWS,
  setInterval, setTimeout, clearInterval, clearTimeout,
  console,
  URL, Date, Math, JSON, Promise, Error, Set, Map, Number, String, Array, Object, Intl, isFinite, parseInt,
  window: { devicePixelRatio: 1, addEventListener: () => {} },
};

const ctx = vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(appPath, 'utf8'), ctx, { filename: 'app.js' });
const run = (code) => vm.runInContext(code, ctx);
const $ = (id) => els.get(id);

let fails = 0;
function runCase(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log('  ✓ ' + name))
    .catch((e) => { console.log('  ✗ ' + name + ' → ' + e.message); fails += 1; });
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}（got ${JSON.stringify(a)}，want ${JSON.stringify(b)}）`); }

(async () => {
  await runCase('首屏还没连上时不糊屏', async () => {
    // loadSession 里会调用 connectWS，这里直接接管
    run("state.nick = '测试'; SID = 'tok'; connectWS();");
    assert(FakeWS.all.length >= 1, '应该建了连接');
    FakeWS.all[FakeWS.all.length - 1].open();
    eq($('offline').hidden, true, '连上后遮罩应隐藏');
    assert(run('everConnected') === true, '应记下已经连上过');
  });

  await runCase('断线 600ms 内先自动重连，不急着糊屏', async () => {
    FakeWS.all[FakeWS.all.length - 1].die();
    await sleep(300);
    eq($('offline').hidden, true, '300ms 时还不该糊屏（给自动重连留时间）');
    await sleep(400);
    eq($('offline').hidden, false, '600ms 后应弹出遮罩');
    assert(/重连/.test($('offline-tip').textContent), '遮罩里应说明正在自动重连');
  });

  await runCase('点「立即连接」立刻建新连接，不等倒计时', async () => {
    const before = FakeWS.all.length;
    $('offline-btn').fire('click');
    eq(FakeWS.all.length, before + 1, '点击后应立即新建一条连接');
    eq($('offline-btn').disabled, true, '连接中按钮应禁用，避免连点');
    eq($('offline-btn').textContent, '正在连接…', '按钮文案应变成正在连接');
    assert(FakeWS.all[FakeWS.all.length - 1].readyState === 0, '新连接应处于 connecting');
  });

  await runCase('连上后遮罩收掉、按钮恢复', async () => {
    FakeWS.all[FakeWS.all.length - 1].open();
    eq($('offline').hidden, true, '连上后遮罩应收起');
    eq($('offline-btn').disabled, false, '按钮应恢复可点');
    eq(run('reconnectAttempt'), 0, '重连计数应清零');
  });

  await runCase('被顶号：遮罩改成「夺回」文案', async () => {
    run("handleWS({t:'replaced', msg:'同一身份已在别处连接'})");
    eq($('offline').hidden, false, '被顶号应弹遮罩');
    eq($('offline-title').textContent, '已在其他窗口连接', '标题应说明被顶号');
    eq($('offline-btn').textContent, '立即重连', '按钮应叫「立即重连」');
    assert(run('state.noReconnect') === true, '应停止自动重连');
  });

  await runCase('被顶号后不自作主张自动重连', async () => {
    const before = FakeWS.all.length;
    run('scheduleReconnect()');
    await sleep(120);
    eq(FakeWS.all.length, before, 'noReconnect 时不应新建连接');
  });

  await runCase('点「立即重连」能夺回身份', async () => {
    const before = FakeWS.all.length;
    $('offline-btn').fire('click');
    eq(FakeWS.all.length, before + 1, '应立刻新建连接');
    assert(run('state.noReconnect') === false, '手动夺回后应恢复自动重连');
    FakeWS.all[FakeWS.all.length - 1].open();
    eq($('offline').hidden, true, '夺回后遮罩应收起');
  });

  console.log(fails === 0 ? '\n断线遮罩 / 重连逻辑全部通过' : `\n${fails} 项失败`);
  process.exit(fails === 0 ? 0 : 1);
})().catch((e) => { console.error('✗ 加载失败: ' + e.message); process.exit(1); });
