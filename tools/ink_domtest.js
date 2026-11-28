// 划线标记 + 结束后亮牌的前端逻辑测试。
// 用极简 DOM + canvas 桩跑真实 app.js：这里验的是「玩家手里会发生什么」，
// 不是像素：笔迹有没有落下、撤销/清除能不能回退、刷新后还在不在、亮牌有没有画上去。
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
    this.parentElement = null;
  }
  get classList() { return new ClassList(this); }
  set className(v) { this._cls = new Set(String(v || '').split(/\s+/).filter(Boolean)); }
  get className() { return [...this._cls].join(' '); }
  set innerHTML(v) { this._html = v; if (!v) this.children = []; }
  get innerHTML() { return this._html; }
  appendChild(c) { c.parentElement = this; this.children.push(c); return c; }
  addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); }
  removeEventListener() {}
  setAttribute() {}
  setPointerCapture() {}
  releasePointerCapture() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; }
  querySelector(sel) {
    const m = /data-cell="([^"]+)"/.exec(sel);
    if (m) return this.children.find((c) => c.dataset && c.dataset.cell === m[1]) || null;
    return null;
  }
  querySelectorAll() { return []; }
  fire(type, ev) {
    const list = this._listeners[type] || [];
    list.forEach((fn) => fn(ev));
    return list.length;
  }
}

class Ctx2D {
  constructor() { this.strokes = 0; this.dots = 0; }
  setTransform() {}
  clearRect() {}
  beginPath() {}
  moveTo() {}
  lineTo() {}
  quadraticCurveTo() {}
  arc() {}
  fill() { this.dots += 1; }
  stroke() { this.strokes += 1; }
}

class Canvas extends El {
  constructor() {
    super('canvas');
    this.width = 0;
    this.height = 0;
    this.ctx = new Ctx2D();
  }
  getContext() { return this.ctx; }
}

function makeStorage() {
  return {
    _d: new Map(),
    getItem(k) { return this._d.has(k) ? this._d.get(k) : null; },
    setItem(k, v) { this._d.set(k, String(v)); },
    removeItem(k) { this._d.delete(k); },
    get length() { return this._d.size; },
  };
}

// load 起一个独立页面：同一份 localStorage 传进去就能模拟「刷新页面」
function load(storage) {
  const els = new Map();
  const canvas = new Canvas();
  // 真实页面里画布铺在 .board-layer 上，尺寸跟着棋盘走
  const layer = new El('div');
  layer.className = 'board-layer';
  layer.appendChild(canvas);
  els.set('ink-enemy', canvas);

  const doc = {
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
    localStorage: storage,
    fetch: () => Promise.reject(new Error('offline (stub)')),
    WebSocket: class { constructor() { this.readyState = 3; } send() {} close() {} addEventListener() {} },
    setInterval: () => 1,
    setTimeout: () => 1,
    clearInterval: () => {},
    clearTimeout: () => {},
    console,
    URL, Date, Math, JSON, Promise, Error, Set, Map, Number, String, Array, Object, Intl, isFinite, parseInt,
    window: { devicePixelRatio: 2, addEventListener: () => {} },
  };

  const ctx = vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(appPath, 'utf8'), ctx, { filename: 'app.js' });
  return { ctx, els, canvas };
}

let fails = 0;
function run(name, fn) {
  try {
    fn();
    console.log('  ✓ ' + name);
  } catch (e) {
    console.log('  ✗ ' + name + ' → ' + e.message);
    fails += 1;
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}（got ${a}，want ${b}）`); }

const storage = makeStorage();
const page = load(storage);
const { ctx, els, canvas } = page;

function ev(x, y, extra) {
  return Object.assign({
    clientX: x, clientY: y, pointerId: 1, pointerType: 'mouse', button: 0,
    cancelable: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; },
  }, extra || {});
}
function evalIn(code) { return vm.runInContext(code, ctx); }
function inRoom(room) {
  evalIn(`state.room = ${JSON.stringify(room)}; state.solo = null; render();`);
}
function draw(pts) {
  canvas.fire('pointerdown', ev(pts[0][0], pts[0][1]));
  for (let i = 1; i < pts.length; i++) canvas.fire('pointermove', ev(pts[i][0], pts[i][1]));
  canvas.fire('pointerup', ev(pts[pts.length - 1][0], pts[pts.length - 1][1]));
}

const roomPlaying = {
  id: 'r1', code: 'ABC123', state: 'playing', me: 0, names: ['甲', '乙'],
  turn: 0, finished: false, winner: -1, alive: [3, 3],
  my_cells: ['A3', 'B3'], my_planes: [{ cells: ['A3', 'B3'], head: 'A3', alive: true }],
  my_marks: [], enemy_marks: [{ cell: 'C5', fb: '中', by: 0 }],
  last_shot: { cell: 'C5', fb: '中', by: 0 }, deadline_ms: Date.now() + 60000, turn_sec: 300,
};

run('画布按棋盘尺寸 × DPR 初始化', () => {
  eq(evalIn('ink.ready'), true, '划线模块应就绪');
  eq(canvas.width, 800, '画布宽应为 400×2');
  eq(canvas.height, 800, '画布高应为 400×2');
});

run('划线模式下拖动画出一笔（坐标归一化）', () => {
  inRoom(roomPlaying);
  evalIn('inkSetMode(true)');
  eq(evalIn('ink.on'), true, '应进入划线模式');
  draw([[40, 40], [120, 80], [200, 200], [260, 240]]);
  eq(evalIn('ink.strokes.length'), 1, '应落下一笔');
  const pts = evalIn('ink.strokes[0].pts');
  assert(pts.length >= 3, '应记录多个采样点');
  assert(Math.abs(pts[0][0] - 0.1) < 0.01 && Math.abs(pts[0][1] - 0.1) < 0.01,
    `起点应归一化到棋盘内，实际 ${JSON.stringify(pts[0])}`);
  assert(pts.every((p) => p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1), '所有点应在 0..1 内');
});

run('划线模式下点击格子不会开火', () => {
  // 画布盖在棋盘上，事件不会再落到 .cell 上；这里再确认没有别的入口误触发
  const before = evalIn('JSON.stringify(state.room)');
  canvas.fire('pointerdown', ev(220, 220));
  canvas.fire('pointerup', ev(220, 220));
  eq(evalIn('JSON.stringify(state.room)'), before, '对局状态不应变化');
  eq(evalIn('ink.strokes.length'), 2, '单击应留下一个点');
});

run('退出划线模式后不再吃指针事件', () => {
  evalIn('inkSetMode(false)');
  eq(evalIn('ink.on'), false, '应退出划线模式');
  eq(canvas.classList.contains('on'), false, '画布应释放指针事件');
  const n = evalIn('ink.strokes.length');
  canvas.fire('pointerdown', ev(300, 300));
  canvas.fire('pointerup', ev(300, 300));
  eq(evalIn('ink.strokes.length'), n, '未开划线时不应落笔');
});

run('撤销回退一笔', () => {
  evalIn('inkUndo()');
  eq(evalIn('ink.strokes.length'), 1, '应只剩一笔');
});

run('清除后能撤销回来（误点不丢分析）', () => {
  evalIn('inkSetMode(true)');
  draw([[10, 10], [100, 100]]);
  const before = evalIn('ink.strokes.length');
  evalIn('inkClear()');
  eq(evalIn('ink.strokes.length'), 0, '清除后应为空');
  evalIn('inkUndo()');
  eq(evalIn('ink.strokes.length'), before, '撤销应恢复清除前的笔迹');
  evalIn('inkSetMode(false)');
});

run('笔迹按房间存进 localStorage', () => {
  const key = 'pd_ink_v1:room:r1';
  assert(storage.getItem(key), '应写入 storage');
  const data = JSON.parse(storage.getItem(key));
  assert(Array.isArray(data.strokes) && data.strokes.length > 0, 'storage 里应有笔迹');
});

run('刷新页面（重连回同一房间）笔迹还在', () => {
  const again = load(storage);
  vm.runInContext(`state.room = ${JSON.stringify(roomPlaying)}; state.solo = null; render();`, again.ctx);
  const n = vm.runInContext('ink.strokes.length', again.ctx);
  assert(n > 0, '重开后应读回笔迹');
  eq(vm.runInContext('ink.canvas.width', again.ctx), 800, '重开后画布尺寸应一致');
});

run('结束后亮牌：敌情图叠加对方飞机 + 机头', () => {
  const done = Object.assign({}, roomPlaying, {
    state: 'done', finished: true, winner: 0, reason: 'win',
    opp_planes: [
      { cells: ['E5', 'E6', 'E7', 'F5', 'F6', 'F7'], head: 'E5', alive: true },
      { cells: ['J10'], head: 'J10', alive: false },
    ],
  });
  inRoom(done);
  const board = els.get('board-enemy');
  eq(board.classList.contains('revealed'), true, '棋盘应标记为已亮牌');
  const cell = board.children.find((c) => c.dataset && c.dataset.cell === 'E5');
  assert(cell, '找不到 E5');
  assert(cell.classList.contains('p0'), 'E5 应属于 1 号机');
  assert(cell.classList.contains('head'), 'E5 是机头，应有 head 标记');
  const cell2 = board.children.find((c) => c.dataset && c.dataset.cell === 'J10');
  assert(cell2.classList.contains('lost'), '被击落的飞机应带 lost 标记');
  eq(evalIn('ink.on'), false, '亮牌后应自动退出划线模式');
  const hint = els.get('ink-hint');
  assert(/已亮牌/.test(hint.textContent), '提示条应说明已亮牌');
});

run('未结束时不亮牌，敌情图只显示打过的格子', () => {
  inRoom(roomPlaying);
  const board = els.get('board-enemy');
  eq(board.classList.contains('revealed'), false, '不应标记亮牌');
  const c5 = board.children.find((c) => c.dataset && c.dataset.cell === 'C5');
  assert(c5.classList.contains('hit'), 'C5 应显示命中');
  const e5 = board.children.find((c) => c.dataset && c.dataset.cell === 'E5');
  assert(!e5.classList.contains('p0'), '对局中不能出现对方飞机的颜色');
});

run('练习局打完也亮牌', () => {
  evalIn(`state.room = null; state.solo = {
    id: 's9', finished: true, winner: 0, alive: 1, enemy_alive: 0, shots: 12, hits: 5,
    my_planes: [], my_plane_groups: [], my_marks: [], enemy_marks: [{ cell: 'D4', fb: '死', by: 0 }],
    enemy_planes: [{ cells: ['D4', 'D5'], head: 'D4', alive: false }],
  }; render();`);
  const board = els.get('board-enemy');
  eq(board.classList.contains('revealed'), true, '练习局也应亮牌');
  const d4 = board.children.find((c) => c.dataset && c.dataset.cell === 'D4');
  assert(d4.classList.contains('p0'), 'D4 应显示为对方的飞机');
});

run('观战不显示划线工具', () => {
  evalIn(`state.room = null; state.solo = null; state.spectate = {
    code: 'ABC123', names: ['甲', '乙'], shots: [], finished: false, turn: 0,
  }; render();`);
  eq(els.get('ink-tools').hidden, true, '观战时工具条应隐藏');
});

console.log(fails === 0 ? '\n划线 / 亮牌逻辑全部通过' : `\n${fails} 项失败`);
process.exit(fails === 0 ? 0 : 1);
