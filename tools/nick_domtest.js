// 首次进入的昵称弹窗：随机词库合法性、按钮、确定/重名流程。
const fs = require('fs');
const vm = require('vm');
const appPath = process.argv[2];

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
    this.children = []; this.dataset = {}; this.style = {};
    this._cls = new Set(); this._html = '';
    this.hidden = false; this.disabled = false; this.value = ''; this.textContent = '';
    this._listeners = {};
  }
  get classList() { return new ClassList(this); }
  set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get className() { return [...this._cls].join(' '); }
  set innerHTML(v) { this._html = v; if (!v) this.children = []; }
  get innerHTML() { return this._html; }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener() {} setAttribute() {} focus() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; }
  querySelector() { return null; } querySelectorAll() { return []; }
  fire(type, ev) { (this._listeners[type] || []).forEach((fn) => fn(ev || { preventDefault() {} })); }
}
function makeStorage() {
  const d = new Map();
  return { getItem: (k) => (d.has(k) ? d.get(k) : null),
           setItem: (k, v) => d.set(k, String(v)), removeItem: (k) => d.delete(k) };
}
const els = new Map();
const doc = {
  getElementById: (id) => { if (!els.has(id)) els.set(id, new El()); return els.get(id); },
  createElement: (tag) => new El(tag), querySelector: () => null, querySelectorAll: () => [],
  elementFromPoint: () => null, addEventListener: () => {},
};
const sandbox = {
  document: doc, location: { href: 'http://127.0.0.1:28082/' },
  sessionStorage: makeStorage(), localStorage: makeStorage(),
  fetch: () => Promise.reject(new Error('offline (stub)')),
  WebSocket: class { constructor() { this.readyState = 3; } send() {} close() {} addEventListener() {} },
  setInterval: () => 1, setTimeout: (fn) => { if (typeof fn === 'function') { /* 不真正触发 */ } return 1; },
  clearInterval: () => {}, clearTimeout: () => {}, console,
  URL, Date, Math, JSON, Promise, Error, Set, Map, Number, String, Array, Object, Intl, isFinite, parseInt,
  window: { devicePixelRatio: 1, addEventListener: () => {} },
};
const ctx = vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(appPath, 'utf8'), ctx, { filename: 'app.js' });
const run = (code) => vm.runInContext(code, ctx);
const $ = (id) => els.get(id);
let fails = 0;
function runCase(name, fn) {
  return Promise.resolve().then(fn)
    .then(() => console.log('  ✓ ' + name))
    .catch((e) => { console.log('  ✗ ' + name + ' → ' + e.message); fails += 1; });
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}（got ${JSON.stringify(a)}，want ${JSON.stringify(b)}）`); }

(async () => {
  await runCase('词库 50 条、全部符合服务端昵称规则', () => {
    const pool = run('NICK_POOL');
    eq(pool.length, 50, '应有 50 条');
    for (const n of pool) {
      assert([...n].length >= 2 && [...n].length <= 12, `${n} 长度不对`);
      assert(/^[\p{L}\p{N}_\-]+$/u.test(n), `${n} 含不允许的字符`);
    }
  });

  await runCase('随机昵称来自词库，且与当前框里的不同', () => {
    run("showNickModal();");
    const input = run("$('nick-input')");
    input.value = poolFirst();
    const rnd = run("$('nick-random')");
    rnd.fire('click');
    const got = input.value;
    assert(run('NICK_POOL').includes(got), '应来自词库');
    assert(got !== poolFirst(), '不该和当前一样');
    eq(run("$('nick-modal-msg').hidden"), true, '点随机应清掉错误提示');
  });

  await runCase('确定：写入昵称和 token，关闭弹窗', async () => {
    run('globalThis.__posted = []; call = async (path, opts) => { globalThis.__posted.push(JSON.parse(opts.body)); return { nick: "测试昵称", token: "tok123" }; };');
    const input = run("$('nick-input')");
    input.value = '暴躁奶糖';
    await run('submitNick()');
    eq($('nickmodal').hidden, true, '成功后应关闭弹窗');
    eq(run('state.nick'), '测试昵称', '应写入昵称');
    eq(vm.runInContext('sessionStorage.getItem("pd_sid")', ctx), 'tok123', '应写入 token');
    eq(vm.runInContext('globalThis.__posted[0].nick', ctx), '暴躁奶糖', '应把输入的昵称提交给服务端');
  });

  await runCase('重名：弹窗保持打开并提示', async () => {
    run('call = async () => { throw new Error("这个昵称已被占用"); }; showNickModal();');
    const input = run("$('nick-input')");
    input.value = '占了的名';
    await run('submitNick()');
    eq($('nickmodal').hidden, false, '失败时弹窗应留着');
    eq($('nick-modal-msg').textContent, '这个昵称已被占用', '应显示服务端错误');
    eq($('nick-ok').disabled, false, '按钮应恢复可点');
  });

  console.log(fails === 0 ? '\n首次昵称流程全部通过' : `\n${fails} 项失败`);
  process.exit(fails === 0 ? 0 : 1);
})().catch((e) => { console.error('✗ 加载失败: ' + e.message); process.exit(1); });

function poolFirst() { return run('NICK_POOL')[0]; }
