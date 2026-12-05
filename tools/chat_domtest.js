// 对局聊天前端逻辑测试：渲染、屏蔽、发送、换局清空。
// 用极简 DOM 桩跑真实 app.js，不测像素，只测"玩家看到什么、发出去什么"。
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
    this.textContent = '';
    this.scrollTop = 0;
    this.scrollHeight = 0;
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
  focus() {}
  getBoundingClientRect() { return { left: 0, top: 0, width: 400, height: 400 }; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  fire(type, ev) { (this._listeners[type] || []).forEach((fn) => fn(ev || { preventDefault() {} })); }
}

function makeStorage() {
  const d = new Map();
  return {
    getItem: (k) => (d.has(k) ? d.get(k) : null),
    setItem: (k, v) => d.set(k, String(v)),
    removeItem: (k) => d.delete(k),
  };
}

const els = new Map();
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
  localStorage: makeStorage(),
  fetch: () => Promise.reject(new Error('offline (stub)')),
  WebSocket: class { constructor() { this.readyState = 3; } send() {} close() {} addEventListener() {} },
  setInterval: () => 1,
  setTimeout: () => 1,
  clearInterval: () => {},
  clearTimeout: () => {},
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
  try { fn(); console.log('  ✓ ' + name); }
  catch (e) { console.log('  ✗ ' + name + ' → ' + e.message); fails += 1; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}（got ${JSON.stringify(a)}，want ${JSON.stringify(b)}）`); }

const entries = () => $('chat-list').children;

runCase('没进局不显示聊天面板', () => {
  run("state.nick='甲'; state.room=null; state.spectate=null; syncChatContext();");
  eq($('chat').hidden, true, '大厅里不该出现聊天面板');
});

runCase('进局后显示，并给出空提示', () => {
  run("state.room={id:'r1',me:0,names:['甲','乙'],state:'playing'}; syncChatContext(); renderChat();");
  eq($('chat').hidden, false, '对局中应显示聊天面板');
  eq(entries().length, 1, '空列表应只有一行提示');
  eq(entries()[0].textContent, '还没有人说话', '提示文案不对');
});

runCase('收消息：对手、自己、观战样式区分', () => {
  run("handleWS({t:'chat',by:1,name:'乙',text:'你好啊'});");
  eq(entries().length, 1, '应渲染一条消息');
  eq(entries()[0].children[1].textContent, '你好啊', '内容不对');
  assert(!entries()[0].classList.contains('me'), '对手消息不应靠右');

  run("handleWS({t:'chat',by:0,name:'甲',text:'我来了'});");
  eq(entries().length, 2, '应有两条');
  assert(entries()[1].classList.contains('me'), '自己的消息应靠右');
  eq(entries()[1].children[0].textContent, '我', '自己应显示「我」');

  run("handleWS({t:'chat',by:-1,name:'丙',text:'围观'});");
  eq(entries().length, 3, '应有三条');
  assert(entries()[2].classList.contains('spec'), '观战消息应有 spec 标记');
});

runCase('屏蔽对手：只剩自己的和观战的', () => {
  run("setChatMute(true);");
  eq(entries().length, 2, '屏蔽后应该只剩两条（我 + 观战）');
  eq(entries()[0].children[1].textContent, '我来了', '自己的消息应保留');
  eq(entries()[1].children[1].textContent, '围观', '观战消息不应被屏蔽');

  run("setChatMute(false);");
  eq(entries().length, 3, '取消屏蔽后应恢复显示');
});

runCase('超长消息前端也截断到 120 字', () => {
  const long = '飞'.repeat(300);
  run(`handleWS({t:'chat',by:1,name:'乙',text:${JSON.stringify(long)}})`);
  const last = entries()[entries().length - 1];
  const bubble = last.children[last.children.length - 1];
  eq([...bubble.textContent].length, 120, '应截断到 120 字');
});

runCase('消息当作纯文本渲染（不会被当成 HTML）', () => {
  run("handleWS({t:'chat',by:1,name:'乙',text:'<img src=x onerror=1>'});");
  const wraps = entries()[entries().length - 1];
  const bubble = wraps.children[wraps.children.length - 1];
  eq(bubble.textContent, '<img src=x onerror=1>', '内容应原样当文本');
  eq(bubble.innerHTML, '', '不应写入 innerHTML');
});

runCase('发送：只有非空才发，发完清空输入框', () => {
  run('globalThis.__sent = []; ws = { readyState: 1, send: (d) => globalThis.__sent.push(d) };');
  const input = run("$('chat-input')"); // 元素在首次用到时才被创建
  input.value = '  开一局？  ';
  $('chat-form').fire('submit');
  const got = vm.runInContext('globalThis.__sent', ctx);
  eq(got.length, 1, '应发出一条消息');
  eq(JSON.parse(got[0]).t, 'chat', '消息类型应为 chat');
  eq(JSON.parse(got[0]).text, '开一局？', '应去掉首尾空格');
  eq(input.value, '', '发完应清空输入框');

  input.value = '   ';
  $('chat-form').fire('submit');
  eq(vm.runInContext('globalThis.__sent', ctx).length, 1, '空白消息不应发送');
});

runCase('同一个人连续发言只显示一次名字', () => {
  run("state.chat = []; state.chatKey=''; syncChatContext();");
  run("handleWS({t:'chat',by:1,name:'乙',text:'第一句'});");
  run("handleWS({t:'chat',by:1,name:'乙',text:'第二句'});");
  run("handleWS({t:'chat',by:0,name:'甲',text:'插一句'});");
  run("handleWS({t:'chat',by:1,name:'乙',text:'第三句'});");
  const rows = entries();
  eq(rows.length, 4, '应有四条消息');
  eq(rows[0].children.length, 2, '第一条应有名字 + 气泡');
  eq(rows[1].children.length, 1, '同一人接着说，不该再显示名字');
  assert(rows[1].classList.contains('cont'), '连续消息应带 cont 标记（行距收紧）');
  eq(rows[1].children[0].textContent, '第二句', '第二条只留气泡');
  eq(rows[2].children.length, 2, '换人说话要重新显示名字');
  eq(rows[3].children.length, 2, '换回上一个人，也要重新显示名字');
});

runCase('别人发言：敌情图上方弹气泡，60 字截断', () => {
  run("hideChatPop(); handleWS({t:'chat',by:1,name:'乙',text:'  一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十  '});");
  eq($('chat-pop').hidden, false, '应弹出气泡');
  eq($('chat-pop-who').textContent, '乙', '应显示说话人');
  eq([...$('chat-pop-text').textContent].length, 61, '60 字 + 省略号');
});

runCase('自己发言不弹；观战发言带标记', () => {
  run("hideChatPop(); handleWS({t:'chat',by:0,name:'甲',text:'我自己说的'});");
  eq($('chat-pop').hidden, true, '自己的消息不弹');
  run("handleWS({t:'chat',by:-1,name:'老李',text:'围观一下'});");
  eq($('chat-pop').hidden, false, '观战消息应弹');
  assert($('chat-pop').classList.contains('spec'), '应带 spec 标记');
  assert(/观战/.test($('chat-pop-who').textContent), '说话人应标观战');
});

runCase('屏蔽时不弹气泡，换局收起气泡', () => {
  run("setChatMute(true); hideChatPop(); handleWS({t:'chat',by:1,name:'乙',text:'被屏蔽的话'});");
  eq($('chat-pop').hidden, true, '屏蔽后不弹');
  run("setChatMute(false); handleWS({t:'chat',by:1,name:'乙',text:'又说话了'});");
  eq($('chat-pop').hidden, false, '取消屏蔽后应弹');
  run("state.room={id:'r9',me:0,names:['甲','乙'],state:'playing'}; syncChatContext();");
  eq($('chat-pop').hidden, true, '换局应收起气泡');
});

runCase('换一局自动清空聊天记录', () => {
  run("state.room={id:'r2',me:1,names:['甲','乙'],state:'playing'}; syncChatContext();");
  assert(!entries().some((e) => e.children.length && e.children[1].textContent === '围观'),
    '上一局的消息不该带到新局');
});

runCase('开局掷骰子：布阵阶段不演，进入对局时显示先手', () => {
  run("hideDice(); state.spectate=null; state.room={id:'d1',me:0,names:['楠哥','阿伟'],state:'placing'}; handleWS({t:'room', room:state.room});");
  eq($('dice').hidden, true, '布阵阶段不该演骰子');
  run("handleWS({t:'room', room:{id:'d1',me:0,names:['楠哥','阿伟'],state:'playing',turn:1,my_dice:2,opp_dice:5}});");
  eq($('dice').hidden, false, '进入对局应演骰子');
  eq($('dice-result').textContent, '我方 2 点 · 对方 5 点', '应显示双方点数');
  eq($('dice-winner').textContent, '阿伟 先手', '应显示先手是谁');
  run("handleWS({t:'room.left'});");
  eq($('dice').hidden, true, '离房应收起');

  // 刷新：首帧直接是 playing（没有经过 placing），不该重播骰子
  run("hideDice(); state.room=null; handleWS({t:'room', room:{id:'d2',me:0,names:['楠哥','阿伟'],state:'playing',turn:0,my_dice:3,opp_dice:2}});");
  eq($('dice').hidden, true, '刷新后首帧就是对局，不该重播骰子');
});

runCase('常用语：11 条，按对局节奏排列', () => {
  assert(run('PHRASES.length') === 11, '应有 11 条常用语');
  eq(run('PHRASES[0]'), '王牌飞行员申请出战！', '第一条应是开局亮相');
  eq(run('PHRASES[PHRASES.length-1]'), '不要走，决战到天明！', '最后一条应是收尾挑衅');
});

runCase('点箭头展开、点短语直接发送', () => {
  run('closePhrases(); globalThis.__sent = []; ws = { readyState: 1, send: (d) => globalThis.__sent.push(d) };');
  const btn = run("$('chat-phrases-btn')");
  btn.fire('click');
  const panel = run("$('chat-phrases')");
  eq(panel.hidden, false, '应展开面板');
  eq(panel.children.length, 11, '应有 11 个短语按钮');
  eq(panel.children[0].textContent, '王牌飞行员申请出战！', '短语顺序不对');
  const input = run("$('chat-input')");
  input.value = '旧内容';
  panel.children[0].fire('click');
  const got = vm.runInContext('globalThis.__sent', ctx);
  eq(got.length, 1, '点短语应直接发出一条消息');
  eq(JSON.parse(got[0]).text, '王牌飞行员申请出战！', '应发送短语内容');
  eq(input.value, '', '发完应清空输入框');
  eq(panel.hidden, true, '点完应收起面板');

  btn.fire('click');
  eq(panel.hidden, false, '再点箭头应重新展开');
  btn.fire('click');
  eq(panel.hidden, true, '第三次点击应收起');
});

console.log(fails === 0 ? '\n对局聊天逻辑全部通过' : `\n${fails} 项失败`);
process.exit(fails === 0 ? 0 : 1);
