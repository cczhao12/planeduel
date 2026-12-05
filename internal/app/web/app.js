// 纸上打飞机 · 前端（含真人邀请对战）
// 视角约定：左 = 布阵图（自己的飞机），右 = 敌情图（空白，只记我打出来的结果）

const API = new URL('./api/', location.href.replace(/[^/]*$/, ''));
const ROWS = 'ABCDEFGHIJ';

const state = {
  nick: '',
  token: '',
  channel: '',
  room: null,   // 真人房（优先显示）
  solo: null,   // 练习局
  players: [],
  invite: null,
  spectate: null,
  noReconnect: false,
  chat: [],          // 当前这局的聊天记录（只存在内存里，房间没了就没了）
  chatKey: '',       // 记录属于哪一局，换局自动清空
  chatMute: false,   // 屏蔽对手消息（存 localStorage）
};

const $ = (id) => document.getElementById(id);

// 一个标签页一个身份：token 存 sessionStorage，同一台电脑开两个窗口也能各用各的昵称
let SID = sessionStorage.getItem('pd_sid') || '';
function setSID(t) {
  SID = t || '';
  if (SID) sessionStorage.setItem('pd_sid', SID);
  else sessionStorage.removeItem('pd_sid');
}

async function call(path, opts = {}) {
  const res = await fetch(new URL(path, API), {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      ...(SID ? { 'X-Session': SID } : {}),
      ...(opts.headers || {}),
    },
    ...opts,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `请求失败（${res.status}）`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function setMsg(node, text, kind) {
  node.textContent = text || '';
  node.className = 'msg' + (kind ? ' ' + kind : '');
}

// ---------------------------------------------------------------- 首次进入：起昵称
// 五套风格混一个池子：飞行员代号 / 反差萌 / 沙雕自黑 / 意象 / 整句梗。
// 服务端限制：2～12 字，只允许文字、字母、数字、_、-，所以这里不放空格和 emoji。
const NICK_POOL = [
  // A 飞行员代号
  '王牌企鹅', '酱油飞行员', '迷路轰炸机', '代飞师傅', '机头掠夺者',
  '飞行菜鸟', '夜航老司机', '航线迷路王', '螺旋桨骑士', '云端快递员',
  // B 反差萌
  '暴躁奶糖', '凶残汤圆', '社恐炮弹', '摆烂王牌', '傲娇油条',
  '温柔轰炸机', '胆小飞行员', '粘人小飞机', '害羞的机头', '软萌战斗机',
  // C 沙雕自黑
  '咸鱼飞行员', '秃头机长', '一架就坠', '只会平A', '人机混合体',
  '坠机艺术家', '油钱都没了', '飞机是借的', '落地成盒', '全程靠蒙',
  // D 意象流
  '云朵机场', '月亮航线', '星星停机坪', '风的航班', '晚霞驾驶舱',
  '云端邮局', '清晨机库', '银河跑道', '蓝色塔台', '漂流机翼',
  // E 整句梗
  '决战到天明', '别打了我投', '机头保不住', '给阿姨倒咖啡', '搞快点搞快点',
  '王牌申请出战', '让我想一想', '你有点东西', '就这就这', '求你别打我',
];

function randomNick() {
  const cur = (($('nick-input') || {}).value || '').trim();
  for (let i = 0; i < 40; i++) {
    const n = NICK_POOL[Math.floor(Math.random() * NICK_POOL.length)];
    if (n !== cur) return n;
  }
  return NICK_POOL[0];
}

function showNickModal() {
  const box = $('nickmodal');
  if (!box) return;
  box.hidden = false;
  const msg = $('nick-modal-msg');
  if (msg) { msg.textContent = ''; msg.hidden = true; }
  const input = $('nick-input');
  if (input) { input.value = ''; if (input.focus) input.focus(); }
}

function hideNickModal() {
  const box = $('nickmodal');
  if (box) box.hidden = true;
}

async function submitNick() {
  const input = $('nick-input');
  const nick = ((input && input.value) || '').trim();
  const msg = $('nick-modal-msg');
  if (nick.length < 2 || nick.length > 12) {
    if (msg) { msg.textContent = '昵称要 2～12 个字'; msg.hidden = false; }
    return;
  }
  const btn = $('nick-ok');
  if (btn) btn.disabled = true;
  try {
    const r = await call('session', { method: 'POST', body: JSON.stringify({ nick }) });
    state.nick = r.nick;
    if (r.token) setSID(r.token);
    const shown = $('nick');
    if (shown) shown.value = r.nick;
    setMsg($('nick-msg'), `你好，${r.nick}`, 'ok');
    hideNickModal();
    connectTransport();
    renderPlayers();
  } catch (e) {
    if (msg) { msg.textContent = (e && e.message) || '这个昵称用不了，换一个'; msg.hidden = false; }
  } finally {
    if (btn) btn.disabled = false;
  }
}

function initNickModal() {
  const form = $('nick-form');
  if (form) form.addEventListener('submit', (e) => {
    if (e.preventDefault) e.preventDefault();
    submitNick();
  });
  const rnd = $('nick-random');
  if (rnd) rnd.addEventListener('click', () => {
    const input = $('nick-input');
    if (input) { input.value = randomNick(); if (input.focus) input.focus(); }
    const msg = $('nick-modal-msg');
    if (msg) { msg.textContent = ''; msg.hidden = true; }
  });
}

// ---------------------------------------------------------------- WebSocket
let ws = null;
let heartbeat = null;

function wsURL() {
  const base = API.href.replace(/api\/$/, '');
  return base.replace(/^http/, 'ws') + 'ws' + (SID ? '?sid=' + encodeURIComponent(SID) : '');
}

function setTurnbar(main, sub, cls, timer) {
  $('turnbar-main').textContent = main;
  $('turnbar-sub').textContent = sub || '';
  const bar = document.getElementById('turnbar');
  if (bar) bar.className = 'turnbar' + (cls ? ' ' + cls : '');
  const t = $('duel-timer');
  if (t && timer !== undefined) { t.textContent = timer || ''; }
}

function setConn(text, on) {
  const el = $('conn');
  if (!el) return;
  el.textContent = text;
  el.className = 'chip' + (on ? ' on' : ' warn');
}

function send(obj) {
  if (transport === 'poll') {
    if (!pollAlive) {
      $('log').textContent = '连接已断开，正在重连…（稍等一秒再点）';
      return false;
    }
    // 长轮询模式：上行原样 POST 原来的 WS 帧。
    // 不 await —— 协议里上行本来就不返回结果（结果从 poll 拿），
    // 等响应只是白白多耗一个 RTT。keepalive 让关页面/切后台时也能发出去。
    call('wsmsg', { method: 'POST', body: JSON.stringify(obj), keepalive: true }).catch(() => {});
    return true;
  }
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(obj));
    return true;
  }
  $('log').textContent = '连接已断开，正在重连…（稍等一秒再点）';
  return false;
}

// ---------------------------------------------------------------- 连接与重连
let reconnectTimer = null;
let reconnectTick = null;
let reconnectAttempt = 0;
let lastPongAt = 0;          // 最近一次收到 pong 的时间：判断"僵尸连接"
let roomGuardTimer = null;   // 重连后等房间状态的兜底计时
let lastWakeAt = 0;          // 前后台事件会连着来，避免重复探测
let offlineTimer = null;     // 断线遮罩的延迟显示（先给自动重连一点机会）
let everConnected = false;   // 首屏还没连上时不要弹遮罩

// 传输通道：ws（局域网/直连，默认）| poll（飞牛 dav 等不支持 WS 的入口）
// 探测到 WS 被拦时自动降级并记在 localStorage，以后直接走长轮询。
let transport = 'ws';
let pollGen = 0;       // 长轮询代际：换通道/重连时让旧循环退出
let pollAlive = false; // 长轮询循环是否在跑
const RECONNECT_WAIT = 2;    // 秒，断线后多久重试
const ROOM_GUARD_MS = 4000;  // 重连后这么久还没收到房间状态，就当这局已经没了

function wsAlive() { return !!ws && ws.readyState === 1; }
function transportAlive() { return transport === 'poll' ? pollAlive : wsAlive(); }

// 页面在后台时不要维持"在线"：停心跳、停轮询、停重连。
// 服务端只认 lastSeen，静默超过 idleLimit（150s）就会回收这条连接并从在线列表消失；
// 回到前台 wakeUp() 会重新连上（fresh=1 重推房间，座位还在就能直接回对局）。
function pageHidden() {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden';
}

function initTransport() {
  // 手动切换入口：?transport=ws / ?transport=poll（换网络环境后自救用）
  const q = (location.search || '').match(/[?&]transport=(ws|poll)(?:&|$)/);
  if (q) {
    transport = q[1];
    try { localStorage.setItem('pd_transport', transport); } catch (e) { /* 忽略 */ }
    return;
  }
  try {
    if (localStorage.getItem('pd_transport') === 'poll') transport = 'poll';
  } catch (e) { /* 隐身模式：用默认 WS */ }
}

// connectTransport 是所有"要连上"的入口：按当前通道分发
function connectTransport(force) {
  if (transport === 'poll') { connectPoll(); return; }
  connectWS(force);
}

// 连接就绪后的公共善后（WS 与长轮询共用）
function onTransportOpen() {
  reconnectAttempt = 0;
  everConnected = true;
  lastPongAt = Date.now();
  stopReconnect();
  hideOffline();
  const btn = $('reconnect');
  if (btn) btn.hidden = true;
  setConn('已连接', true);
  send({ t: 'players' });
  watchRoomAfterReconnect();
}

// closeTransport 掐掉当前通道（含让长轮询循环退出）
function closeTransport() {
  pollGen += 1;
  pollAlive = false;
  if (ws) {
    try { ws.onopen = ws.onmessage = ws.onclose = null; ws.close(); } catch (e) { /* 忽略 */ }
    ws = null;
  }
  clearInterval(heartbeat);
}

// WS 被中间层拦掉（握手失败 / 3 秒没连上）→ 永久降级到长轮询
function downgradeToPoll() {
  if (transport === 'poll') return;
  transport = 'poll';
  try { localStorage.setItem('pd_transport', 'poll'); } catch (e) { /* 忽略 */ }
  stopReconnect();
  connectPoll();
}

// connectPoll 启动长轮询：下行 hold 住等事件，上行走 /api/wsmsg
function connectPoll() {
  if (!state.nick && !SID) { setConn('未登录，无法连接', false); return; }
  closeTransport();
  transport = 'poll';
  const gen = ++pollGen;
  pollAlive = true;
  stopReconnect();
  setConn('正在连接…', false);
  pollLoop(gen);
}

async function pollLoop(gen) {
  let first = true;
  while (transport === 'poll' && gen === pollGen) {
    // 切到后台就停下来：每轮 poll 都会刷新 lastSeen，后台继续轮询 = 永远显示在线。
    // 回到前台后循环继续（若期间被服务端回收，下一轮会自动新建连接并重推房间）。
    while (pageHidden() && gen === pollGen && transport === 'poll') {
      await new Promise((res) => { setTimeout(res, 2000); });
    }
    if (gen !== pollGen) return;

    let r = null;
    // 20 秒 hold 由服务端控制；客户端 40 秒兜底，防止链路半死不活时永远挂着
    const ac = new AbortController();
    const guard = setTimeout(() => ac.abort(), 40000);
    try {
      // fresh=1 只给每次连接的第一轮：让服务端重新 attach（接管座位 + 重推房间），
      // 否则刷新后复用旧连接会拿不到 room，页面一直卡在"正在连接"
      const url = 'poll?wait=20000' + (first ? '&fresh=1' : '');
      r = await call(url, { signal: ac.signal });
    } catch (e) {
      if (gen !== pollGen) return;
      pollAlive = false;
      scheduleReconnect();
      return;
    } finally {
      clearTimeout(guard);
    }
    if (gen !== pollGen) return;

    lastPongAt = Date.now(); // 任何一次 poll 返回都说明链路活着
    if (first) { first = false; onTransportOpen(); }

    if (r && r.closed) {
      pollAlive = false;
      state.noReconnect = true;
      stopReconnect();
      setConn('已在其他窗口连接', false);
      showOffline({
        title: '已在其他窗口连接',
        sub: '如果这是你刚刷新、或者只想用当前窗口，点下面按钮把这局夺回来',
        btn: '立即重连',
      });
      return;
    }
    for (const ev of (r && r.events) || []) handleWS(ev);
  }
}

// ---------------------------------------------------------------- 断线遮罩
// 手机切后台再回来，连接往往已经没了，棋盘还停在那儿，点哪都没反应。
// 这里盖一层毛玻璃 + 一个大按钮：一眼知道断了，点一下就接上。
function showOffline(opts) {
  const box = $('offline');
  if (!box) return;
  const o = opts || {};
  const title = $('offline-title');
  const sub = $('offline-sub');
  const tip = $('offline-tip');
  const btn = $('offline-btn');
  if (title) title.textContent = o.title || '连接已断开';
  if (sub) sub.textContent = o.sub || '切出去再回来常常会断，点下面按钮立刻接上，不用刷新';
  if (tip) tip.textContent = o.tip || '';
  if (btn) {
    btn.disabled = !!o.busy;
    btn.textContent = o.busy ? '正在连接…' : (o.btn || '立即连接');
  }
  box.hidden = false;
}

function hideOffline() {
  clearTimeout(offlineTimer);
  offlineTimer = null;
  const box = $('offline');
  if (box) box.hidden = true;
  const btn = $('offline-btn');
  if (btn) { btn.disabled = false; btn.textContent = '立即连接'; }
}

// offlineSoon 先别急着糊屏：局域网重连常常两三百毫秒就好了，糊一下反而闪。
function offlineSoon(delay) {
  if (!everConnected) return; // 首屏加载时还没连上，属正常流程
  clearTimeout(offlineTimer);
  offlineTimer = setTimeout(() => {
    if (wsAlive()) return;
    showOffline({ tip: reconnectAttempt ? `正在自动重连…（第 ${reconnectAttempt} 次）` : '' });
  }, delay === undefined ? 600 : delay);
}

function refreshOfflineTip(left) {
  const box = $('offline');
  if (!box || box.hidden) return;
  const tip = $('offline-tip');
  if (tip) tip.textContent = left > 0 ? `正在自动重连… 还剩 ${left}s` : '正在重连…';
}

function stopReconnect() {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (reconnectTick) { clearInterval(reconnectTick); reconnectTick = null; }
}

// scheduleReconnect 显示真实的倒计时，并在倒计时结束时真的去重连
function scheduleReconnect() {
  if (state.noReconnect) {
    setConn('已在其他窗口连接', false);
    const b = $('reconnect');
    if (b) b.hidden = false; // 保留手动夺回入口，避免看起来"卡死"
    return;
  }
  reconnectAttempt += 1;
  const btn = $('reconnect');
  if (btn) btn.hidden = false;

  let left = RECONNECT_WAIT;
  const label = () => `连接中断，${left}s 后重连（第 ${reconnectAttempt} 次）`;
  stopReconnect();
  setConn(label(), false);
  offlineSoon(600);
  // 遮罩已经在了：按钮放回可点状态，倒计时同步过去
  const box = $('offline');
  if (box && !box.hidden) showOffline({ tip: label() });

  reconnectTick = setInterval(() => {
    left -= 1;
    if (left > 0) {
      setConn(label(), false);
      refreshOfflineTip(left);
    } else {
      clearInterval(reconnectTick);
      reconnectTick = null;
      setConn(`正在重连…（第 ${reconnectAttempt} 次）`, false);
      refreshOfflineTip(0);
    }
  }, 1000);

  reconnectTimer = setTimeout(() => {
    stopReconnect();
    // 后台不重连：否则每 2 秒新建一条连接，反而把自己一直"刷"成在线
    if (pageHidden()) { setConn('已转入后台', false); return; }
    // 连续失败两次，可能是服务端重启把会话弄丢了（登录态在内存里）：
    // 先换一张门票再连，别拿着旧 token 无限重试。
    if (reconnectAttempt >= 2) {
      refreshSessionToken().finally(() => connectTransport());
    } else {
      connectTransport();
    }
  }, RECONNECT_WAIT * 1000);
}

// refreshSessionToken 重新领一个会话（服务端重启 / 会话过期后自救）。
// 拿不到就保持原样，下一轮重连继续试。
let refreshingSession = false;
async function refreshSessionToken() {
  if (refreshingSession) return;
  refreshingSession = true;
  try {
    const s = await call('session');
    if (s && s.authenticated) {
      // 会话还有效：只同步 token（服务端可能换过 cookie），绝不换身份
      if (s.token && s.token !== SID) setSID(s.token);
      return;
    }
    if (s && s.channel !== 'gateway') {
      // 独立端口/本机入口：重新领一个游客昵称，身份变了也没关系（这局本来就没了）
      const g = await call('session', { method: 'POST', body: JSON.stringify({ nick: '' }) });
      if (g && g.token) {
        setSID(g.token);
        state.nick = g.nick;
        const input = $('nick');
        if (input) input.value = g.nick;
      }
    }
  } catch (e) {
    /* 网络还没恢复，下一轮重试 */
  } finally {
    refreshingSession = false;
  }
}

// connectWS 建连接。force=true 时先掐掉旧连接（切后台回来常见的"僵尸连接"）
function connectWS(force) {
  if (!state.nick && !SID) {
    setConn('未登录，无法连接', false);
    return;
  }
  // 已经在连 / 已经连上就别重复建：focus、visibilitychange、online 可能同时触发
  if (!force && ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  if (ws) {
    // 主动换连接：先摘掉回调，否则旧连接的 onclose 会再排一次重连，把新连接踢掉
    try {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.close();
    } catch (e) { /* 忽略 */ }
    ws = null;
  }
  stopReconnect();
  setConn('正在连接…', false);

  let sock;
  try {
    sock = new WebSocket(wsURL());
  } catch (e) {
    scheduleReconnect();
    return;
  }
  ws = sock;
  let opened = false;
  // 通道探测：3 秒还没握手成功，八成是被中间层剥了 Upgrade 头（飞牛 dav 就是这样）
  const probe = setTimeout(() => {
    if (ws !== sock || opened) return;
    try { sock.onclose = null; sock.close(); } catch (e) { /* 忽略 */ }
    downgradeToPoll();
  }, 3000);

  sock.onopen = () => {
    if (ws !== sock) return;
    opened = true;
    clearTimeout(probe);
    onTransportOpen();
  };
  sock.onmessage = (e) => {
    if (ws !== sock) return;
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    handleWS(msg);
  };
  sock.onclose = () => {
    if (ws !== sock) return; // 旧连接的回调，忽略
    clearTimeout(probe);
    clearInterval(heartbeat);
    // 本页从来没连上过就断了 → 判定这个入口不支持 WS，后续改用长轮询
    if (!opened && !everConnected) { downgradeToPoll(); return; }
    scheduleReconnect();
  };

  clearInterval(heartbeat);
  heartbeat = setInterval(() => {
    if (pageHidden()) return; // 后台静默：不发心跳，让服务端把这条连接自然回收
    if (!wsAlive()) return;
    // 60 秒一个 pong 都没收到：连接已经死了（锁屏/切网/后台被掐），主动换一条
    if (lastPongAt && Date.now() - lastPongAt > 60000) {
      forceReconnect();
      return;
    }
    send({ t: 'ping' });
  }, 25000);
}

// 重连成功后服务端会立刻把房间状态推回来（断线接管座位）。
// 4 秒还没来，说明这局已经结束或被回收（离开太久 / 服务重启），别让玩家对着残局发呆。
function watchRoomAfterReconnect() {
  clearTimeout(roomGuardTimer);
  if (!state.room) return;
  roomGuardTimer = setTimeout(() => {
    if (!state.room) return;
    state.room = null;
    state.spectate = null;
    $('log').className = 'log err';
    $('log').textContent = '这局已经结束或房间已不存在（离开太久 / 服务重启），已回到大厅。';
    render();
  }, ROOM_GUARD_MS);
}

function forceReconnect() {
  if (state.noReconnect) return;
  stopReconnect();
  if (transport === 'poll') { connectPoll(); return; }
  connectWS(true);
}

// wakeUp 处理"从后台回来"：不等倒计时，立刻确认连接还活着。
// 手机上切出去回微信，系统经常悄悄掐掉 WebSocket，但页面还停在「已连接」。
function wakeUp() {
  if (typeof document !== 'undefined' && document.visibilityState &&
      document.visibilityState !== 'visible') return;
  if (state.noReconnect) return; // 被顶号：等玩家自己点「立即重连」
  if (!state.nick && !SID) return;

  const now = Date.now();
  if (now - lastWakeAt < 1500) return; // 几个事件连着来，只探一次
  lastWakeAt = now;

  if (!transportAlive()) {
    reconnectAttempt = 0;
    connectTransport();
    offlineSoon(400); // 400ms 还没连上就糊屏，让玩家知道"在连了"
    return;
  }
  if (transport === 'poll') return; // 长轮询靠请求本身探活，不用 ping
  // 看着还连着，但可能是"僵尸连接"：发个 ping，1.5 秒没回音就当断了
  const at = now;
  send({ t: 'ping' });
  setTimeout(() => {
    if (!wsAlive() || lastPongAt >= at) return;
    forceReconnect();
  }, 1500);
}

// 页面回到前台 / 网络恢复 / 从往返缓存恢复：都立刻检查一次连接
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { wakeUp(); return; }
    // 刚切后台：停掉倒计时/遮罩提示，回到前台由 wakeUp 接管
    if (reconnectTimer) { stopReconnect(); setConn('已转入后台', false); }
  });
}
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('pageshow', (e) => { if (e && e.persisted) wakeUp(); });
  window.addEventListener('online', () => wakeUp());
  window.addEventListener('focus', () => { if (!transportAlive()) wakeUp(); });
}

function handleWS(msg) {
  switch (msg.t) {
    case 'pong':
      lastPongAt = Date.now();
      break;
    case 'chat':
      onChat(msg);
      break;
    case 'players':
      state.players = msg.list || [];
      renderPlayers();
      break;
    case 'invite':
      state.invite = msg;
      $('invite-from').textContent = `${msg.from} 想和你打一局`;
      $('invite-modal').hidden = false;
      break;
    case 'invite.sent':
      $('log').textContent = `已向 ${msg.to} 发出邀请…`;
      break;
    case 'invite.declined':
      $('log').textContent = `${msg.by} 拒绝了邀请`;
      break;
    case 'invite.expired':
      $('log').textContent = `邀请 ${msg.to} 已超时`;
      break;
    case 'room': {
      const was = state.room && state.room.state;
      clearTimeout(roomGuardTimer); // 重连后房间状态回来了，取消"这局没了"的兜底
      state.room = msg.room;
      state.solo = null;
      $('invite-modal').hidden = true;
      if (msg.room && msg.room.state === 'placing') adoptPlacing(msg.room);
      render();
      // 只有「布阵 → 对局」这一帧演骰子。
      // 刷新/重连时首帧直接就是 playing（was 为空或已是 playing），必须跳过，
      // 否则每次刷新都会重播一遍。
      if (msg.room && msg.room.state === 'playing' && was === 'placing') {
        playDice(msg.room.turn, msg.room.my_dice || 0, msg.room.opp_dice || 0);
      }
      break;
    }
    case 'spectate':
      state.spectate = msg.spectate;
      state.room = null;
      $('invite-modal').hidden = true;
      render();
      break;
    case 'room.left':
      state.room = null;
      state.spectate = null;
      hideDice();
      render();
      break;
    case 'timeout':
      $('log').textContent = msg.winner === state.room?.me ? '对手超时，你赢了' : '你超时了，判负';
      break;
    case 'dup':
    case 'replaced':
      // 同一个身份在别处连上了（刷新/另开窗口/旧连接僵死）：停止自动重连，
      // 但留一个「立即重连」按钮 —— 点一下就能把身份夺回来。
      state.noReconnect = true;
      stopReconnect();
      setConn('已在其他窗口连接', false);
      {
        const btn = $('reconnect');
        if (btn) btn.hidden = false;
      }
      showOffline({
        title: '已在其他窗口连接',
        sub: '如果这是你刚刷新、或者只想用当前窗口，点下面按钮把这局夺回来',
        btn: '立即重连',
      });
      $('log').className = 'log err';
      $('log').textContent = (msg.msg || '') +
        ' 如果这是你刚刷新或只想用当前窗口，点「立即重连」即可继续这局。';
      break;
    case 'info':
      $('log').className = 'log';
      $('log').textContent = msg.msg;
      break;
    case 'error':
      $('log').className = 'log err';
      $('log').textContent = msg.msg;
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------- 常用语
// 按对局节奏排：开局亮相 → 布阵嘲讽 → 催促/思考 → 交火嘲讽 → 收尾挑衅
const PHRASES = [
  '王牌飞行员申请出战！',
  '你这布阵，像极了我第一次玩',
  '你这飞机是租来的吧？',
  '搞快点，搞快点！',
  '让我想想',
  '打不中，根本打不中～',
  '就这？就这？',
  '你有点东西',
  '敌方飞机已阵亡，请节哀',
  '给阿姨倒一杯卡布奇诺',
  '不要走，决战到天明！',
];
let phrasesOpen = false;

function closePhrases() {
  const panel = $('chat-phrases');
  const btn = $('chat-phrases-btn');
  if (panel) panel.hidden = true;
  if (btn) btn.setAttribute('aria-expanded', 'false');
  phrasesOpen = false;
}

function openPhrases() {
  const panel = $('chat-phrases');
  if (!panel) return;
  // 懒建一次：条目不多，点开时才生成 DOM
  if (!panel.children.length) {
    for (const text of PHRASES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chat-phrase';
      b.textContent = text;
      b.addEventListener('click', () => {
        closePhrases();
        sendChat(text); // 点一下就发出去，不用再点「发送」
      });
      panel.appendChild(b);
    }
  }
  panel.hidden = false;
  const btn = $('chat-phrases-btn');
  if (btn) btn.setAttribute('aria-expanded', 'true');
  phrasesOpen = true;
}

// ---------------------------------------------------------------- 掷骰子
// 服务端开局时随机选先手，结果就在 room.turn：这里只负责把结果演出来，
// 不新增消息、不新增字段。
let diceTimer = null;

function playDice(first, my, opp) {
  const box = $('dice');
  if (!box) return;
  clearTimeout(diceTimer);
  box.hidden = false;
  const result = $('dice-result');
  const winner = $('dice-winner');
  const names = state.room && state.room.names;
  // 点数由服务端按视角下发：1 秒内先看到"我方 X 点 · 对方 Y 点"，再看到谁先手
  if (result) {
    result.textContent = (my > 0 && opp > 0)
      ? `我方 ${my} 点 · 对方 ${opp} 点`
      : '';
  }
  if (winner) {
    winner.textContent = names && names[first]
      ? `${names[first]} 先手`
      : (first === 0 ? '甲方先手' : '乙方先手');
  }
  diceTimer = setTimeout(() => { box.hidden = true; }, 4500); // 结果出来后再留 1.5 秒
}

function hideDice() {
  clearTimeout(diceTimer);
  diceTimer = null;
  const box = $('dice');
  if (box) box.hidden = true;
}

// ---------------------------------------------------------------- 对局聊天
// 消息只在内存里：不落库、不写 localStorage，换局/退房即清空。
// 屏蔽只挡「对手」（观战者不算），关掉屏蔽还能看到之前的记录。
const CHAT_KEEP = 100;

function chatVisible() { return !!(state.room || state.spectate); }

function chatKeyOf() {
  if (state.room) return 'room:' + state.room.id;
  if (state.spectate) return 'spec:' + (state.spectate.code || '');
  return '';
}

// 换一局就换一张纸：聊天记录不跨局
function syncChatContext() {
  const box = $('chat');
  if (box) box.hidden = !chatVisible();
  if (!chatVisible()) hideChatPop();
  const mute = $('chat-mute');
  if (mute) mute.hidden = !state.room; // 观战没有"对手"可屏蔽
  const key = chatKeyOf();
  if (key === state.chatKey) return;
  state.chatKey = key;
  state.chat = [];
  hideChatPop();
  renderChat();
}

function chatMuted(m) {
  return state.chatMute && !!state.room && m.by >= 0 && m.by !== state.room.me;
}

function renderChat() {
  const list = $('chat-list');
  if (!list) return;
  const items = (state.chat || []).filter((m) => !chatMuted(m));
  list.innerHTML = '';
  if (!items.length) {
    const p = document.createElement('p');
    p.className = 'chat-empty';
    p.textContent = (state.chat || []).length ? '对方的消息已屏蔽（点右上角恢复）' : '还没有人说话';
    list.appendChild(p);
    return;
  }
  // 只渲染最近 60 条，长局也不会把 DOM 撑大。
  // 同一个人连续说话时只在第一条上显示名字，后面几条紧挨着，像聊天软件那样。
  let prev = null;
  for (const m of items.slice(-60)) {
    const cont = !!prev && prev.name === m.name && prev.by === m.by;
    const wrap = document.createElement('div');
    wrap.className = 'chat-msg' + (m.me ? ' me' : '') + (m.by < 0 ? ' spec' : '') + (cont ? ' cont' : '');
    if (!cont) {
      const who = document.createElement('span');
      who.className = 'who';
      who.textContent = m.me ? '我' : (m.name || '对手');
      wrap.appendChild(who);
    }
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    bubble.textContent = m.text; // 只走 textContent，绝不让消息变成 HTML
    wrap.appendChild(bubble);
    list.appendChild(wrap);
    prev = m;
  }
  list.scrollTop = list.scrollHeight;
}

// 别人说话时在布阵图上弹一下：4 秒自动收起，不接收点击，不挡操作。
let chatPopTimer = null;
let chatPopOutTimer = null;

function hideChatPop() {
  clearTimeout(chatPopTimer);
  clearTimeout(chatPopOutTimer);
  chatPopTimer = null;
  chatPopOutTimer = null;
  const pop = $('chat-pop');
  if (pop) { pop.hidden = true; pop.classList.remove('out'); }
}

function showChatPop(m) {
  const pop = $('chat-pop');
  if (!pop || !chatVisible()) return;
  hideChatPop();
  const who = $('chat-pop-who');
  const text = $('chat-pop-text');
  if (who) who.textContent = m.by < 0 ? (m.name || '观战') + ' · 观战' : (m.name || '对手');
  if (text) {
    const s = String(m.text || '').replace(/\s+/g, ' ').trim();
    text.textContent = s.length > 60 ? s.slice(0, 60) + '…' : s;
  }
  pop.classList.toggle('spec', m.by < 0);
  pop.hidden = false;
  void pop.offsetWidth; // 强制回流，让出现动画每次都从头播
  chatPopTimer = setTimeout(() => {
    pop.classList.add('out');
    chatPopOutTimer = setTimeout(() => { pop.hidden = true; pop.classList.remove('out'); }, 220);
  }, 4000);
}

function onChat(m) {
  if (!m || typeof m.text !== 'string') return;
  const by = typeof m.by === 'number' ? m.by : -1;
  const item = {
    name: String(m.name || ''),
    text: m.text.slice(0, 120),
    by,
    me: !!state.nick && m.name === state.nick, // 昵称在 hub 里唯一，用它判断"是不是我"
  };
  state.chat.push(item);
  if (state.chat.length > CHAT_KEEP) state.chat.shift();
  renderChat();
  // 只弹别人的消息；自己发的和被屏蔽的不弹，免得自己干扰自己
  if (!item.me && !chatMuted(item)) showChatPop(item);
}

function sendChat(text) {
  const input = $('chat-input');
  if (!input) return;
  // 传了 text 就是常用语直接发；不传就取输入框内容（回车/点发送）
  const msg = (text === undefined ? (input.value || '') : text).trim();
  if (!msg) return;
  if (!send({ t: 'chat', text: msg })) return; // 没连上就先留着草稿
  input.value = '';
}

function setChatMute(on) {
  state.chatMute = !!on;
  try { localStorage.setItem('pd_chat_mute', state.chatMute ? '1' : '0'); } catch (e) { /* 忽略 */ }
  const btn = $('chat-mute');
  if (btn) {
    btn.classList.toggle('on', state.chatMute);
    btn.textContent = state.chatMute ? '已屏蔽对方' : '屏蔽对方';
    if (btn.setAttribute) btn.setAttribute('aria-pressed', state.chatMute ? 'true' : 'false');
  }
  renderChat();
}

function initChat() {
  const form = $('chat-form');
  if (form) form.addEventListener('submit', (e) => {
    if (e.preventDefault) e.preventDefault();
    sendChat();
  });
  const pbtn = $('chat-phrases-btn');
  if (pbtn) pbtn.addEventListener('click', (e) => {
    if (e && e.stopPropagation) e.stopPropagation();
    if (phrasesOpen) closePhrases(); else openPhrases();
  });
  if (document.addEventListener) {
    document.addEventListener('click', (e) => {
      if (!phrasesOpen || !e || !e.target) return;
      const panel = $('chat-phrases');
      const btn = $('chat-phrases-btn');
      if (panel && panel.contains && panel.contains(e.target)) return;
      if (btn && btn.contains && btn.contains(e.target)) return;
      closePhrases();
    });
    document.addEventListener('keydown', (e) => {
      if (phrasesOpen && e.key === 'Escape') { closePhrases(); e.preventDefault(); }
    });
  }
  const mute = $('chat-mute');
  if (mute) mute.addEventListener('click', () => setChatMute(!state.chatMute));
  let saved = false;
  try { saved = localStorage.getItem('pd_chat_mute') === '1'; } catch (e) { saved = false; }
  setChatMute(saved);
}

// ---------------------------------------------------------------- 棋盘
function buildBoard(node, clickable) {
  node.innerHTML = '';
  const corner = document.createElement('div');
  corner.className = 'lbl';
  node.appendChild(corner);

  for (let c = 1; c <= 10; c++) {
    const d = document.createElement('div');
    d.className = 'lbl';
    d.textContent = c;
    node.appendChild(d);
  }

  for (let r = 0; r < 10; r++) {
    const lab = document.createElement('div');
    lab.className = 'lbl';
    lab.textContent = ROWS[r];
    node.appendChild(lab);

    for (let c = 0; c < 10; c++) {
      const d = document.createElement('div');
      d.className = 'cell';
      const name = ROWS[r] + (c + 1);
      d.dataset.cell = name;
      if (clickable) d.addEventListener('click', () => fire(name));
      node.appendChild(d);
    }
  }
}

function paintBoard(node, ownCells, marks, live) {
  node.classList.toggle('live', !!live);
  for (const cell of node.children) {
    if (!cell.classList.contains('cell')) continue;
    const name = cell.dataset.cell;
    cell.className = 'cell';
    if (ownCells && ownCells.has(name)) cell.classList.add('own');
    const fb = marks.get(name);
    if (fb === '空') cell.classList.add('miss', 'shot');
    else if (fb === '中') cell.classList.add('hit', 'shot');
    else if (fb === '死') cell.classList.add('kill', 'shot');
  }
}

// ---------------------------------------------------------------- 渲染
function render() {
  const r = state.room;
  const sp = state.spectate;
  $('duel-box').hidden = !r;
  $('spec-box').hidden = !sp;
  $('idle-box').hidden = !!r || !!sp;

  if (r) renderDuel(r);
  else if (sp) renderSpectate(sp);
  else renderSolo();

  renderPlayers();
  inkSyncChrome();
  syncChatContext();
}

function setTitles(mine, enemy) {
  const a = $('title-mine');
  const b = $('title-enemy');
  if (a) a.textContent = mine;
  if (b) b.textContent = enemy;
}

function resetTitles() {
  setTitles('布 阵 图', '敌 情 图');
}

// 观战：只能看到已经打出来的格子；房主结束后才亮出双方布阵
function renderSpectate(s) {
  inkSetContext(''); // 观战不给划线，棋盘是双方的，不掺自己的推演
  $('board-enemy').classList.remove('revealed');
  if (ink.canvas) ink.canvas.classList.remove('faded');
  const shots = s.shots || [];
  const marksP0 = new Map(shots.filter((m) => m.by === 1).map((m) => [m.cell, m.fb]));
  const marksP1 = new Map(shots.filter((m) => m.by === 0).map((m) => [m.cell, m.fb]));
  const rev0 = new Set(s.finished ? (s.reveal[0] || []) : []);
  const rev1 = new Set(s.finished ? (s.reveal[1] || []) : []);

  paintBoard($('board-mine'), rev0, marksP0, false);
  paintBoard($('board-enemy'), rev1, marksP1, false);

  setTitles(`${s.names[0] || '甲'} 的棋盘`, `${s.names[1] || '乙'} 的棋盘`);

  const st = $('spec-status');
  if (s.finished) {
    const why = s.winner === 0 ? s.names[0] : s.names[1];
    st.textContent = `🏆 ${why || '胜者'} 获胜（已亮牌）`;
    st.className = 'status done';
    setTurnbar('观战 · 已结束', `${s.names[0]} vs ${s.names[1]}`, 'done', '');
  } else {
    const turnName = s.turn === 0 ? s.names[0] : s.names[1];
    st.textContent = `观战中：${turnName || ''} 出手`;
    st.className = 'status wait';
    setTurnbar('观战模式', `${s.names[0]} vs ${s.names[1]}　${s.viewers} 人旁观`, 'theirs', '');
  }

  $('stats').hidden = false;
  $('st-alive').textContent = s.alive ? s.alive[0] : '-';
  $('st-enemy').textContent = s.alive ? s.alive[1] : '-';
  $('st-shots').textContent = (s.shots || []).length;
  $('st-hits').textContent = (s.shots || []).filter((m) => m.fb !== '空').length;
  $('log').textContent = '你正在观战：看不到未被打中的布阵，结束后自动亮牌。';
}

function renderDuel(r) {
  inkSetContext(inkKeyOf('room', r.id));
  if (r.state === 'placing') {
    renderPlacing(r);
    return;
  }
  $('placing-bar').hidden = true;
  const planes = (r.my_planes || []).map(asPlane);
  const myMarks = new Map((r.my_marks || []).map((m) => [m.cell, m.fb]));
  const enemyMarks = new Map((r.enemy_marks || []).map((m) => [m.cell, m.fb]));
  const live = r.state === 'playing' && r.turn === r.me;

  // 结束后亮牌：把对手真实的飞机排列画到敌情图上，我打出的命中/击落仍然压在上面
  const over = r.state === 'done' || !!r.finished;
  const oppPlanes = over ? (r.opp_planes || []).map(asPlane) : [];
  const reveal = oppPlanes.length > 0;

  paintPlanes($('board-mine'), planes, myMarks, false, -1);
  $('board-mine').classList.remove('editing');
  if (reveal) {
    paintPlanes($('board-enemy'), oppPlanes, enemyMarks, false, -1);
    $('board-enemy').classList.remove('live');
    inkSetMode(false); // 已经亮牌，划线模式自动退出
  } else {
    paintBoard($('board-enemy'), null, enemyMarks, live);
  }
  $('board-enemy').classList.toggle('revealed', reveal);
  if (ink.canvas) ink.canvas.classList.toggle('faded', reveal);

  setTitles(`${r.names[r.me] || '我'} 的布阵`,
    reveal ? `${r.names[1 - r.me] || '对手'} 的布阵` : `${r.names[1 - r.me] || '对手'} 的敌情`);
  applyDuelStatus(r);

  $('duel-code').textContent = r.code || '—';
  if (r.turn_sec) {
    $('duel-timer').dataset.limit = String(r.turn_sec);
  }

  const stats = $('stats');
  stats.hidden = false;
  $('st-alive').textContent = r.alive ? r.alive[r.me] : '-';
  $('st-enemy').textContent = r.alive ? r.alive[1 - r.me] : '-';
  $('st-shots').textContent = (r.enemy_marks || []).length;
  $('st-hits').textContent = (r.enemy_marks || []).filter((m) => m.fb !== '空').length;

  $('log').textContent = r.last_shot
    ? `${r.names[r.last_shot.by] || ''} 打 ${r.last_shot.cell} → ${r.last_shot.fb}`
    : '';
}

// 剩余秒数格式：不足一分钟显示 45s，超过显示 4:32
function fmtLeft(sec) {
  if (sec === null || sec === undefined) return '';
  if (sec >= 60) return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  return `${sec}s`;
}

function leftSeconds(r) {
  if (!r || !r.deadline_ms || r.state !== 'playing') return null;
  return Math.max(0, Math.round((r.deadline_ms - Date.now()) / 1000));
}

// applyDuelStatus 只刷新与时间相关的文字（每秒调用一次），不重建棋盘
function applyDuelStatus(r) {
  if (!r) return;
  const st = $('duel-status');
  const live = r.state === 'playing' && r.turn === r.me;
  const opp = r.names[1 - r.me] || '对手';
  const me = r.names[r.me] || '我';
  const left = leftSeconds(r);
  const leftTxt = left === null ? '' : `（剩余 ${fmtLeft(left)}）`;
  const REASON = {
    win: '三架飞机全部被击落',
    timeout: '回合超时',
    offline: '掉线超过宽限',
    leave: '对手主动离开',
  };

  if (r.state === 'placing') {
    $('duel-rematch').hidden = true;
    const pl = placeLeftSeconds(r);
    const leftTxt2 = pl === null ? '' : `（剩余 ${fmtLeft(pl)}）`;
    if (PLACE.ready) {
      st.textContent = `已锁定，等待对手开始${leftTxt2}`;
      st.className = 'status wait';
      setTurnbar('布阵已锁定', `等待 ${opp} 开始`, 'theirs');
    } else {
      st.textContent = `布阵中：已放 ${PLACE.ships.length} / 3${leftTxt2}`;
      st.className = 'status';
      setTurnbar('布阵阶段', `已放 ${PLACE.ships.length} / 3`, 'mine');
    }
    const chip0 = $('duel-timer');
    if (chip0) {
      chip0.textContent = pl === null ? '' : `剩余 ${fmtLeft(pl)}`;
      chip0.className = 'tb-timer' + (pl !== null && pl <= 20 ? ' warn' : '');
    }
    $('duel-code').textContent = r.code || '—';
    return;
  }
  if (r.state === 'waiting') {
    $('duel-rematch').hidden = true;
    st.textContent = '等待对手加入…';
    st.className = 'status';
    setTurnbar('等待对手加入', `把房间码 ${r.code} 发给朋友`, '');
  } else if (r.finished || r.state === 'done') {
    $('duel-rematch').hidden = false;
    const why = REASON[r.reason] || '对局结束';
    // 亮牌了就在状态条上说一声，免得玩家没注意右边已经翻开了
    const tip = (r.opp_planes && r.opp_planes.length) ? ' · 对方布阵已亮牌' : '';
    if (r.winner === r.me) {
      st.textContent = `🏆 你赢了（${why}）`;
      st.className = 'status done';
      setTurnbar('🏆 你赢了', why + tip, 'done');
    } else {
      st.textContent = `你输了（${why}）`;
      st.className = 'status lose';
      setTurnbar('这局输了', why + tip, 'lose');
    }
  } else if (live) {
    $('duel-rematch').hidden = true;
    const chain = r.last_shot && r.last_shot.by === r.me ? '（连击，继续打）' : '';
    st.textContent = `轮到你出手${leftTxt}${chain}`;
    st.className = 'status';
    setTurnbar(`轮到你（${me}）`, chain ? '连击，继续打' : '点右侧敌情图喊号', 'mine');
  } else {
    $('duel-rematch').hidden = true;
    st.textContent = `等待 ${opp} 出手${leftTxt}`;
    st.className = 'status wait';
    setTurnbar(`等待 ${opp} 出手`, '对手正在选格子', 'theirs');
  }

  // 右上角倒计时胶囊：每秒跟着走
  const chip = $('duel-timer');
  if (chip) {
    chip.textContent = left === null ? '' : `剩余 ${fmtLeft(left)}`;
    chip.className = 'tb-timer' + (left !== null && left <= 20 ? ' warn' : '');
  }

  $('duel-code').textContent = r.code || '—';
  if (r.turn_sec) $('duel-timer').dataset.limit = String(r.turn_sec);
}




function renderSolo() {
  resetTitles();
  const v = state.solo;
  inkSetContext(v ? inkKeyOf('solo', v.id) : '');
  const mine = new Set(v ? v.my_planes : []);
  const myMarks = new Map((v ? v.my_marks : []).map((m) => [m.cell, m.fb]));
  const enemyMarks = new Map((v ? v.enemy_marks : []).map((m) => [m.cell, m.fb]));
  const live = !!v && !v.finished;

  // 练习局的布阵也按机分组上色；老服务端没有分组时退化成打平的格子
  const planes = (v && v.my_plane_groups)
    ? v.my_plane_groups.map(asPlane)
    : [];
  const oppPlanes = (v && v.finished && v.enemy_planes) ? v.enemy_planes.map(asPlane) : [];
  const reveal = oppPlanes.length > 0;

  paintPlanes($('board-mine'), planes, myMarks, false, -1);
  $('board-mine').classList.remove('editing');
  if (reveal) {
    paintPlanes($('board-enemy'), oppPlanes, enemyMarks, false, -1);
    $('board-enemy').classList.remove('live');
    inkSetMode(false);
  } else {
    paintBoard($('board-enemy'), null, enemyMarks, live);
  }
  $('board-enemy').classList.toggle('revealed', reveal);
  if (ink.canvas) ink.canvas.classList.toggle('faded', reveal);
  if (reveal) setTitles('布 阵 图', '陪练的布阵');

  const stats = $('stats');
  if (!v) {
    stats.hidden = true;
    $('log').textContent = '';
    setTurnbar('准备开始', '点「练习：随机陪练」或邀请在线玩家', '', '');
    return;
  }
  stats.hidden = false;
  $('st-alive').textContent = v.alive;
  $('st-enemy').textContent = v.enemy_alive;
  $('st-shots').textContent = v.shots;
  $('st-hits').textContent = v.hits;
  $('log').textContent = v.finished
    ? (v.winner === 0 ? `练习局：你赢了（${v.shots} 发）` : '练习局：陪练赢了')
    : ((v.last || []).map((m) => (m.by === 0 ? `你 ${m.cell}→${m.fb}` : `陪练 ${m.cell}→${m.fb}`)).join('　'));

  if (v.finished) {
    setTurnbar(v.winner === 0 ? '🏆 练习局你赢了' : '练习局输了',
      `共 ${v.shots} 发，命中 ${v.hits}`, v.winner === 0 ? 'done' : 'lose', '');
  } else {
    setTurnbar('练习模式', `对手：随机陪练　已打 ${v.shots} 发`, 'mine', '');
  }
}

function renderPlayers() {
  const list = $('players');
  const all = state.players || [];
  const me = all.find((p) => p.me);
  const idle = all.filter((p) => !p.busy).length;
  $('online-count').textContent = all.length
    ? `${all.length} 在线 · ${idle} 空闲`
    : '';

  // 人多了才显示搜索框
  const tools = $('player-tools');
  if (tools) tools.hidden = all.length <= 6;
  const q = (tools && !tools.hidden ? ($('player-search').value || '') : '').trim().toLowerCase();

  // 排序：空闲的排前面，自己排最前，其余按昵称
  const shown = all
    .filter((p) => !q || p.nick.toLowerCase().includes(q))
    .sort((a, b) => {
      if (a.me !== b.me) return a.me ? -1 : 1;
      if (!!a.busy !== !!b.busy) return a.busy ? 1 : -1;
      return a.nick.localeCompare(b.nick, 'zh');
    });

  list.innerHTML = '';

  if (!shown.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = all.length
      ? `没有匹配「${q}」的玩家`
      : '还没有人进来 —— 把房间码发给朋友，或让对方打开同一个地址';
    list.appendChild(li);
    return;
  }

  for (const p of shown) {
    const li = document.createElement('li');
    if (p.me) li.classList.add('me');
    if (p.busy) li.classList.add('busy');

    const av = document.createElement('span');
    av.className = 'avatar';
    av.textContent = (p.nick || '?').slice(0, 1).toUpperCase();

    const info = document.createElement('div');
    info.className = 'pinfo';
    const name = document.createElement('span');
    name.className = 'pname';
    name.textContent = p.nick;
    const st = document.createElement('span');
    st.className = 'pstate';
    st.textContent = p.me ? '我' : p.busy ? '对局中' : '空闲';
    info.append(name, st);
    li.append(av, info);

    if (p.me) {
      // 自己：状态里已经写了「我」，不再加按钮
    } else if (p.busy || state.room) {
      // 对局中/自己正在打：不放按钮，避免点了没反应
    } else {
      const btn = document.createElement('button');
      btn.className = 'btn-sm invite-btn';
      btn.textContent = '邀请';
      btn.addEventListener('click', () => invite(p.nick, btn));
      li.appendChild(btn);
    }
    list.appendChild(li);
  }

  if (!me && !state.room) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = '设置昵称后才会出现在列表里';
    list.appendChild(li);
  }
}
// ---------------------------------------------------------------- 交互
let shotLockUntil = 0;

// optimisticShot 在敌情图上立刻炸一下：不等服务端回帧，点哪儿哪儿响。
// 用独立绝对定位的元素，不受棋盘重绘影响（服务端结果到达时棋盘会重画）。
function optimisticShot(cell) {
  const board = $('board-enemy');
  if (!board) return;
  let target = null;
  for (const n of board.children) {
    if (n.dataset && n.dataset.cell === cell) { target = n; break; }
  }
  if (!target) return;

  const fx = document.createElement('div');
  fx.className = 'shot-fx';
  fx.style.left = target.offsetLeft + 'px';
  fx.style.top = target.offsetTop + 'px';
  fx.style.width = target.offsetWidth + 'px';
  fx.style.height = target.offsetHeight + 'px';
  board.appendChild(fx);
  setTimeout(() => { if (fx.remove) fx.remove(); }, 600);

  // 手机上补一下轻震，手上有确认感（不支持就静默跳过）
  try { if (navigator.vibrate) navigator.vibrate(12); } catch (e) { /* 忽略 */ }
}

function fire(cell) {
  if (state.room) {
    const r = state.room;
    if (r.state !== 'playing') {
      $('log').textContent = '对局已经结束了';
      return;
    }
    if (r.turn !== r.me) {
      $('log').textContent = `还没轮到你 —— 现在轮到 ${r.names[r.turn] || '对手'}`;
      return;
    }
    // 上行是"发完即走"，本地先锁 400ms 防连点，再立刻播一下炮击反馈
    if (Date.now() < shotLockUntil) return;
    if (!send({ t: 'shot', cell })) return;
    shotLockUntil = Date.now() + 400;
    optimisticShot(cell);
    return;
  }
  if (!state.solo) {
    $('log').textContent = '你还没进入房间：点上面「建房 / 加入」或邀请别人';
    return;
  }
  if (!state.solo || state.solo.finished) return;
  call('solo/fire', {
    method: 'POST',
    body: JSON.stringify({ id: state.solo.id, cell }),
  }).then((v) => { state.solo = v; render(); })
    .catch((e) => { $('log').textContent = e.message; });
}

function segValue(id) {
  const on = document.querySelector('#' + id + ' button.on');
  return on ? on.dataset.v : '';
}

function turnSec() {
  return Number(segValue('turn-limit')) || 300;
}

function ruleContinue() {
  return segValue('rule-continue') === '1';
}

function initSegs() {
  document.querySelectorAll('.seg').forEach((seg) => {
    seg.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn || !seg.contains(btn)) return;
      seg.querySelectorAll('button').forEach((b) => b.classList.remove('on'));
      btn.classList.add('on');
    });
  });
}

function invite(nick, btn) {
  btn.disabled = true;
  btn.textContent = '已邀请…';
  send({ t: 'invite', to: nick, turn_sec: turnSec(), continue_on_hit: ruleContinue() });
  setTimeout(() => { btn.disabled = false; btn.textContent = '邀请游戏'; }, 3000);
}

$('invite-accept').addEventListener('click', () => {
  if (state.invite) send({ t: 'invite.reply', id: state.invite.id, accept: true });
  $('invite-modal').hidden = true;
  state.invite = null;
});

$('invite-decline').addEventListener('click', () => {
  if (state.invite) send({ t: 'invite.reply', id: state.invite.id, accept: false });
  $('invite-modal').hidden = true;
  state.invite = null;
});

$('new-game').addEventListener('click', async () => {
  try {
    state.solo = await call('solo', { method: 'POST', body: '{}' });
    state.room = null;
    render();
  } catch (e) {
    $('log').textContent = e.message;
  }
});

$('create-btn').addEventListener('click', () => send({ t: 'room.create' }));
$('join-btn').addEventListener('click', () => {
  const code = $('join-code').value.trim().toUpperCase();
  if (code.length < 4) { $('log').textContent = '请填房间码'; return; }
  send({ t: 'room.join', code });
});
$('duel-leave').addEventListener('click', () => send({ t: 'room.leave' }));
$('reconnect').addEventListener('click', () => {
  reconnectAttempt = 0;
  state.noReconnect = false; // 手动夺回后恢复正常自动重连
  stopReconnect();
  connectTransport(true);
});

// 遮罩上的大按钮：点了立刻连，不等倒计时
$('offline-btn').addEventListener('click', () => {
  state.noReconnect = false;
  reconnectAttempt = 0;
  stopReconnect();
  const btn = $('offline-btn');
  if (btn) { btn.disabled = true; btn.textContent = '正在连接…'; }
  const tip = $('offline-tip');
  if (tip) tip.textContent = '正在连接…';
  connectTransport(true);
});

$('spec-leave').addEventListener('click', () => send({ t: 'room.leave' }));

$('duel-copy').addEventListener('click', async () => {
  const code = ($('duel-code').textContent || '').trim();
  if (!code || code === '—') return;
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(code);
      ok = true;
    }
  } catch (e) { ok = false; }
  if (!ok) {
    // http 明文页面没有 clipboard API，退回到 execCommand
    try {
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-999px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      document.body.removeChild(ta);
    } catch (e) { ok = false; }
  }
  const btn = $('duel-copy');
  if (ok) {
    btn.textContent = '已复制';
    setTimeout(() => { btn.textContent = '复制'; }, 1500);
  } else {
    const el = $('duel-code');
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges(); sel.addRange(range);
    $('log').className = 'log';
    $('log').textContent = '这个浏览器不允许自动复制，已帮你选中，按 Ctrl+C 即可';
  }
});

$('duel-rematch').addEventListener('click', () => {
  const r = state.room;
  if (!r) return;
  const opp = r.names[1 - r.me];
  if (!opp) {
    $('log').className = 'log err';
    $('log').textContent = '找不到对手信息，请用房间码重新邀请';
    return;
  }
  send({ t: 'invite', to: opp, turn_sec: r.turn_sec || 300, continue_on_hit: !!r.continue_on_hit });
  $('log').className = 'log';
  $('log').textContent = `已向 ${opp} 发出「再来一局」邀请，等对方接受`;
});

$('duel-copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(state.room.code);
    $('log').textContent = '房间码已复制';
  } catch { $('log').textContent = `房间码：${state.room.code}`; }
});

$('nick-save').addEventListener('click', async () => {
  const nick = $('nick').value.trim();
  if (nick.length < 2) { setMsg($('nick-msg'), '至少 2 个字', 'err'); return; }
  try {
    const s = await call('session', { method: 'POST', body: JSON.stringify({ nick }) });
    state.nick = s.nick;
    if (s.token) setSID(s.token); // 改名后这个标签页用新身份（另一个窗口不受影响）
    setMsg($('nick-msg'), `你好，${s.nick}`, 'ok');
    state.noReconnect = false;
    closeTransport();
    connectTransport();
    renderPlayers();
  } catch (e) {
    setMsg($('nick-msg'), e.message, 'err');
  }
});

// ---------------------------------------------------------------- 会话与设置
async function loadSession() {
  try {
    const s = await call('session');
    state.channel = s.channel || '';
    if (s.authenticated) {
      state.nick = s.nick;
      $('nick').value = s.nick;
      if (!SID && s.token) setSID(s.token); // 首次进来把这个标签页的身份钉住
      setMsg($('nick-msg'), s.channel === 'gateway' ? '已按飞牛账号自动登录' : `你好，${s.nick}`, 'ok');
      connectTransport();
    } else if (s.channel !== 'gateway') {
      // 首次来的游客：先弹窗起昵称，确定后才进游戏（不再自动分配「打飞机xxxx」）
      showNickModal();
    } else {
      setSID('');
    }
    // 网关通道：身份固定「管理员」，不显示改名表单与登录提示
    const gateway = s.channel === 'gateway';
    const nameChip = $('me-name');
    if (gateway) {
      nameChip.hidden = false;
      nameChip.textContent = s.nick || '管理员';
      $('nick-edit').hidden = true;
      $('nick-msg').hidden = true;
      $('nick').value = '';
    } else {
      nameChip.hidden = true;
      $('nick-edit').hidden = false;
      $('nick-msg').hidden = false;
    }
    await initSettings(s);
  } catch { /* ignore */ }
}

// 管理权限只由入口决定：飞牛网关 / 本机回环 = 管理员；独立端口永远不是。
// 没有口令，所以这里只看服务端返回的 can_admin。
async function initSettings(ctx) {
  const card = $('settings-card');
  if (!ctx.can_admin) { card.hidden = true; return; }
  card.hidden = false;
  try {
    const s = await call('admin/settings');
    $('settings-box').hidden = false;
    $('port-enabled').checked = s.public_port_enabled;
    $('port').value = s.public_port;
    renderPort(s);
  } catch (e) {
    const n = $('port-status');
    n.textContent = e.message;
    n.className = 'hint err';
  }
}

$('port-apply').addEventListener('click', async () => {
  try {
    const s = await call('admin/settings', {
      method: 'PUT',
      body: JSON.stringify({
        public_port_enabled: $('port-enabled').checked,
        public_port: Number($('port').value),
      }),
    });
    renderPort(s);
  } catch (e) {
    const n = $('port-status');
    n.textContent = e.message;
    n.className = 'hint err';
  }
});

function renderPort(s) {
  const n = $('port-status');
  n.className = 'hint';
  // 服务端状态是准的：端口可能被自动顺延，开关可能被回滚
  $('port-enabled').checked = !!s.public_port_enabled;
  if (s.public_port) $('port').value = s.public_port;

  const live = !!(s.status && s.status.listening);
  const addr = s.status && s.status.addr ? s.status.addr.replace(/^:/, '') : '';

  if (s.public_port_enabled && live) {
    if (s.notice) {
      n.textContent = `${s.notice}，实际监听 ${addr}。`;
      n.className = 'hint warn';
    } else {
      n.textContent = `独立端口监听中：${addr}（局域网/外网可直连）。`;
    }
    return;
  }
  if (!s.public_port_enabled) {
    n.textContent = s.notice
      ? `${s.notice} 请换一个端口再试。`
      : '独立端口已关闭：只能通过飞牛网关（/app/planeduel）访问。';
    n.className = s.notice ? 'hint err' : 'hint';
    return;
  }
  n.textContent = `监听失败：${s.status.error}`;
  n.className = 'hint err';
}


// ---------------------------------------------------------------- 布阵编辑
// 与 game/shape.go 一致的 1513 机型：第 0 个偏移是机头。
const SHAPE_BASE = [[0, 2], [1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [2, 2], [3, 1], [3, 2], [3, 3]];
const ORIENT_NAME = ['朝上', '朝右', '朝下', '朝左'];

// 布阵编辑状态（本地草稿；服务端是最终权威）
const PLACE = {
  ships: [],      // [{row, col, orient}]
  orient: 0,      // 下一个/正在拖动的朝向
  grab: null,     // 正在拖动的已有飞机 {ship, index}（新放的为 null）
  drag: false,    // 是否处于「拖动/待放置」过程中
  selected: -1,   // 当前选中的飞机序号
  hover: null,    // 拖动时鼠标所在的机头格
  ready: false,   // 已按「开始」（锁定）
  msg: '',        // 需要保留一帧以上的提示（例如旋转结果）
  msgKind: '',
  downCell: null, // 按下时所在格（用来区分「单击选中」和「拖动」）
  moved: false,
};

function shapeOutline(orient) {
  let pts = SHAPE_BASE.map(([r, c]) => [r, c]);
  let h = 4;
  const n = ((orient % 4) + 4) % 4;
  for (let k = 0; k < n; k++) {
    pts = pts.map(([r, c]) => [c, h - 1 - r]);
    h = 9 - h;
  }
  return pts;
}

function shipCells(ship) {
  return shapeOutline(ship.orient).map(([dr, dc]) => ({ row: ship.row + dr, col: ship.col + dc }));
}

function headCellOf(ship) {
  const p = shapeOutline(ship.orient)[0];
  return { row: ship.row + p[0], col: ship.col + p[1] };
}

// 以「机头所在格」反推布阵原点
function shipFromHead(headRow, headCol, orient) {
  const p = shapeOutline(orient)[0];
  return { row: headRow - p[0], col: headCol - p[1], orient };
}

function cellNameOf(row, col) { return ROWS[row] + (col + 1); }
function cellPosOf(name) { return { row: ROWS.indexOf(name[0]), col: Number(name.slice(1)) - 1 }; }
function inBoard(c) { return c.row >= 0 && c.row < 10 && c.col >= 0 && c.col < 10; }

function placingActive(r) { return !!r && r.state === 'placing'; }
function placingEditable(r) { return placingActive(r) && !PLACE.ready; }

// adoptPlacing 用服务端的布阵刷新本地草稿（进入布阵、重连、随机/清除的回显）
function adoptPlacing(r) {
  PLACE.ready = !!r.my_ready;
  if (PLACE.drag) return; // 正在拖动时不要打断
  PLACE.ships = (r.placed || []).map((p) => ({ row: p.row, col: p.col, orient: p.orient }));
  if (PLACE.selected >= PLACE.ships.length) PLACE.selected = -1;
}

function placingPlanes() {
  return PLACE.ships.map((s) => {
    const cells = shipCells(s).filter(inBoard).map((c) => cellNameOf(c.row, c.col));
    const h = headCellOf(s);
    return { cells, head: cellNameOf(h.row, h.col), alive: true };
  });
}

// placementValid 判断这份布阵是否能放下（不越界、不与其它飞机重叠）
function placementValid(ship, ignoreIndex) {
  const occ = new Set();
  PLACE.ships.forEach((s, i) => {
    if (i === ignoreIndex) return;
    shipCells(s).forEach((c) => { if (inBoard(c)) occ.add(cellNameOf(c.row, c.col)); });
  });
  return shipCells(ship).every((c) => inBoard(c) && !occ.has(cellNameOf(c.row, c.col)));
}

function shipIndexAt(pos) {
  return PLACE.ships.findIndex((s) =>
    shipCells(s).some((c) => c.row === pos.row && c.col === pos.col));
}

function syncPlacingSend() {
  send({
    t: 'placing.set',
    placements: PLACE.ships.map((s) => ({ row: s.row, col: s.col, orient: s.orient })),
  });
}

function paintPreview(node, cells, ok) {
  for (const cell of node.children) {
    if (cell.classList && cell.classList.contains('cell')) cell.classList.remove('preview-ok', 'preview-bad');
  }
  for (const c of cells) {
    if (!inBoard(c)) continue;
    const el = node.querySelector(`.cell[data-cell="${cellNameOf(c.row, c.col)}"]`);
    if (el) el.classList.add(ok ? 'preview-ok' : 'preview-bad');
  }
}

// paintPlanes 按「每架飞机」上色：p0 / p1 / p2 三种颜色，机头画圆点。
function paintPlanes(node, planes, marks, editing, selected) {
  node.classList.toggle('editing', !!editing);
  const owner = new Map();
  planes.forEach((p, i) => (p.cells || []).forEach((name) => owner.set(name, i)));
  for (const cell of node.children) {
    if (!cell.classList || !cell.classList.contains('cell')) continue;
    const name = cell.dataset.cell;
    cell.className = 'cell';
    const i = owner.get(name);
    if (i !== undefined) {
      cell.classList.add('p' + Math.min(i, 2));
      if (planes[i].head === name) cell.classList.add('head');
      if (editing && i === selected) cell.classList.add('sel');
      if (planes[i].alive === false) cell.classList.add('lost');
    }
    const fb = marks && marks.get(name);
    if (fb === '空') cell.classList.add('miss', 'shot');
    else if (fb === '中') cell.classList.add('hit', 'shot');
    else if (fb === '死') cell.classList.add('kill', 'shot');
  }
}

// setHint 写布阵提示（保持 .hint 样式，不用 setMsg 的 .msg 类）
function setHint(text, kind) {
  const n = $('placing-hint');
  if (!n) return;
  n.textContent = text || '';
  n.className = 'hint' + (kind ? ' ' + kind : '');
}

function placeLeftSeconds(r) {
  if (!r || r.state !== 'placing' || !r.place_deadline_ms) return null;
  return Math.max(0, Math.round((r.place_deadline_ms - Date.now()) / 1000));
}

function renderPlacing(r) {
  const editable = placingEditable(r);
  paintPlanes($('board-mine'), placingPlanes(), new Map(), editable, PLACE.selected);
  paintBoard($('board-enemy'), null, new Map(), false);
  $('board-enemy').classList.remove('revealed');
  if (ink.canvas) ink.canvas.classList.remove('faded');

  setTitles(`${r.names[r.me] || '我'} 的布阵`, `${r.names[1 - r.me] || '对手'} 的敌情`);
  applyDuelStatus(r);
  $('duel-code').textContent = r.code || '—';
  $('stats').hidden = true;
  $('log').textContent = r.opp_ready && !PLACE.ready
    ? '对手已布好并锁定，就等你了'
    : '';
  if (r.turn_sec) $('duel-timer').dataset.limit = String(r.turn_sec);

  // 工具条
  const bar = $('placing-bar');
  bar.hidden = false;
  $('placing-count').textContent = `已放 ${PLACE.ships.length} / 3`;
  $('place-start').hidden = PLACE.ready;
  $('place-start').disabled = PLACE.ships.length !== 3;
  $('place-unready').hidden = !PLACE.ready;
  for (const id of ['place-rotate', 'place-random', 'place-clear']) $(id).disabled = !editable;
  if (PLACE.ready) {
    setHint('布阵已锁定。要重新调整就先点「取消开始」。', 'warn');
  } else if (PLACE.msg) {
    setHint(PLACE.msg, PLACE.msgKind);
  } else if (PLACE.drag) {
    const o = ORIENT_NAME[PLACE.orient];
    const grabbed = PLACE.grab ? `${PLACE.grab.index + 1} 号机` : '新飞机';
    setHint(`拖动中：${grabbed}，${o}，松开落位`, '');
  } else if (PLACE.selected >= 0 && PLACE.ships[PLACE.selected]) {
    const s = PLACE.ships[PLACE.selected];
    setHint(`已选中 ${PLACE.selected + 1} 号机（${ORIENT_NAME[s.orient]}）· 点「↻ 旋转」换方向，双击删除`, '');
  } else {
    setHint('点棋盘放飞机：点哪格，机头就朝哪格；按住已放好的飞机可以拖动，双击删除。', '');
  }

  // 拖动预览
  if (PLACE.drag && PLACE.hover) {
    const ship = shipFromHead(PLACE.hover.row, PLACE.hover.col, PLACE.orient);
    paintPreview($('board-mine'), shipCells(ship), placementValid(ship, -1));
  }
}

// ---------------------------------------------------------------- 布阵交互
function placeBoardEl() { return $('board-mine'); }

function cellFromEvent(e) {
  const el = document.elementFromPoint(e.clientX, e.clientY);
  if (!el || !el.classList || !el.classList.contains('cell')) return null;
  return cellPosOf(el.dataset.cell);
}

function onPlaceDown(e) {
  if (!placingEditable(state.room)) return;
  const t = e.target;
  if (!t || !t.classList || !t.classList.contains('cell')) return;
  const pos = cellPosOf(t.dataset.cell);
  const idx = shipIndexAt(pos);
  PLACE.drag = true;
  PLACE.msg = '';
  PLACE.downCell = pos;
  PLACE.moved = false;
  PLACE.grab = idx >= 0 ? { ship: PLACE.ships[idx], index: idx } : null;
  PLACE.orient = idx >= 0 ? PLACE.ships[idx].orient : PLACE.orient;
  PLACE.hover = idx >= 0 ? headCellOf(PLACE.ships[idx]) : pos;
  PLACE.selected = idx;
  if (idx >= 0) PLACE.ships.splice(idx, 1); // 抓起：从棋盘上摘下来，用预览跟随
  const b = placeBoardEl();
  if (b.setPointerCapture && e.pointerId !== undefined) {
    try { b.setPointerCapture(e.pointerId); } catch { /* 忽略 */ }
  }
  render();
  e.preventDefault();
}

function onPlaceMove(e) {
  if (!PLACE.drag) return;
  const pos = cellFromEvent(e);
  if (!pos) return;
  if (PLACE.downCell && (pos.row !== PLACE.downCell.row || pos.col !== PLACE.downCell.col)) {
    PLACE.moved = true;
  }
  PLACE.hover = pos;
  render();
  e.preventDefault();
}

function onPlaceUp(e) {
  if (!PLACE.drag) return;
  const pos = cellFromEvent(e) || PLACE.hover;
  const back = PLACE.grab; // 拖动已有飞机时非 null；新放飞机时为 null
  PLACE.drag = false;
  PLACE.grab = null;

  // 只是点了一下（没拖动）：仅仅选中它，位置保持不变
  if (back && !PLACE.moved) {
    PLACE.ships.splice(back.index, 0, back.ship);
    PLACE.selected = back.index;
    PLACE.hover = null;
    render();
    e.preventDefault();
    return;
  }
  let ship = null;
  if (pos) {
    const cand = shipFromHead(pos.row, pos.col, PLACE.orient);
    if (placementValid(cand, -1)) ship = cand;
  }
  if (ship) {
    if (back) {
      PLACE.ships.splice(back.index, 0, ship);
      PLACE.selected = back.index;
    } else {
      PLACE.ships.push(ship);
      PLACE.selected = PLACE.ships.length - 1;
    }
    syncPlacingSend();
  } else if (back) {
    PLACE.ships.splice(back.index, 0, back.ship); // 放不下就回原位
    PLACE.selected = back.index;
  }
  PLACE.hover = null;
  render();
  e.preventDefault();
}

function onPlaceCancel() {
  if (!PLACE.drag) return;
  const back = PLACE.grab;
  PLACE.drag = false;
  PLACE.grab = null;
  PLACE.moved = false;
  PLACE.hover = null;
  if (back) PLACE.ships.splice(back.index, 0, back.ship);
  render();
}

function onPlaceDblClick(e) {
  if (!placingEditable(state.room)) return;
  const t = e.target;
  if (!t || !t.classList || !t.classList.contains('cell')) return;
  const idx = shipIndexAt(cellPosOf(t.dataset.cell));
  if (idx < 0) return;
  PLACE.ships.splice(idx, 1);
  PLACE.selected = -1;
  syncPlacingSend();
  render();
  e.preventDefault();
}

$('board-mine').addEventListener('pointerdown', onPlaceDown);
$('board-mine').addEventListener('pointermove', onPlaceMove);
$('board-mine').addEventListener('pointerup', onPlaceUp);
$('board-mine').addEventListener('pointercancel', onPlaceCancel);
$('board-mine').addEventListener('dblclick', onPlaceDblClick);
$('board-mine').addEventListener('contextmenu', (e) => { if (placingActive(state.room)) e.preventDefault(); });

// ringOffsets 返回与原点距离为 d 的一圈偏移（按由近到远排）
function ringOffsets(d) {
  const out = [];
  for (let dr = -d; dr <= d; dr++) {
    for (let dc = -d; dc <= d; dc++) {
      if (Math.max(Math.abs(dr), Math.abs(dc)) !== d) continue;
      out.push([dr, dc]);
    }
  }
  return out;
}

// rotateShip 先试原地旋转；转不开就在附近（最多 3 格）找一个放得下的位置。
// 返回 { ok, moved, msg }
function rotateShip(i) {
  const ship = PLACE.ships[i];
  const head = headCellOf(ship);
  const o = (ship.orient + 1) % 4;

  const cand = shipFromHead(head.row, head.col, o);
  if (placementValid(cand, i)) {
    PLACE.ships[i] = cand;
    syncPlacingSend();
    return { ok: true, moved: false, msg: `${i + 1} 号机已转为${ORIENT_NAME[o]}` };
  }
  for (let d = 1; d <= 3; d++) {
    for (const [dr, dc] of ringOffsets(d)) {
      const t = shipFromHead(head.row + dr, head.col + dc, o);
      if (placementValid(t, i)) {
        PLACE.ships[i] = t;
        syncPlacingSend();
        return { ok: true, moved: true, msg: `${i + 1} 号机已转为${ORIENT_NAME[o]}（自动挪了一点位置）` };
      }
    }
  }
  return { ok: false, moved: false, msg: `这附近放不下${ORIENT_NAME[o]}的机身，先把旁边的飞机挪开或点「清除」重来` };
}

$('place-rotate').addEventListener('click', () => {
  if (!placingEditable(state.room)) return;
  if (PLACE.drag) {
    PLACE.orient = (PLACE.orient + 1) % 4;
    PLACE.msg = `松开后按${ORIENT_NAME[PLACE.orient]}放置`;
    PLACE.msgKind = '';
    render();
    return;
  }
  const i = PLACE.selected;
  if (i >= 0 && PLACE.ships[i]) {
    const res = rotateShip(i);
    PLACE.msg = res.msg;
    PLACE.msgKind = res.ok ? '' : 'err';
    render();
    return;
  }
  PLACE.orient = (PLACE.orient + 1) % 4;
  PLACE.msg = `下一个朝向：${ORIENT_NAME[PLACE.orient]}（点一架飞机可单独旋转它）`;
  PLACE.msgKind = '';
  render();
});

$('place-random').addEventListener('click', () => {
  if (!placingEditable(state.room)) return;
  PLACE.selected = -1;
  PLACE.grab = null;
  PLACE.drag = false;
  send({ t: 'placing.rand' });
});

$('place-clear').addEventListener('click', () => {
  if (!placingEditable(state.room)) return;
  PLACE.ships = [];
  PLACE.selected = -1;
  PLACE.grab = null;
  PLACE.drag = false;
  PLACE.orient = 0;
  syncPlacingSend();
  render();
});

$('place-start').addEventListener('click', () => {
  if (!placingEditable(state.room)) return;
  if (PLACE.ships.length !== 3) {
    setHint('先把 3 架飞机都放好', 'err');
    return;
  }
  PLACE.grab = null;
  PLACE.drag = false;
  PLACE.selected = -1;
  send({ t: 'placing.ready', ready: true });
});

$('place-unready').addEventListener('click', () => {
  if (!placingActive(state.room) || !PLACE.ready) return;
  send({ t: 'placing.ready', ready: false });
});

// ---------------------------------------------------------------- 敌情图划线
// 照着纸面的习惯：在敌情图上划两下，把「这架飞机只可能朝那边」推出来。
// 划线完全是本机行为：不上传、不进房间状态、对手看不到；
// 按房间存在浏览器里，刷新/重连回来还在，换一局就自动换一张纸。
const INK_COLORS = { red: '#d93a3f', amber: '#e08a00', blue: '#2f5fe0' };
const INK_INDEX = 'pd_ink_index_v1';
const INK_PREFIX = 'pd_ink_v1:';
const INK_KEEP = 12;         // 最多留最近 12 局，超出按先后淘汰
const INK_MAX_POINTS = 6000; // 单局点数上限，别让一整局的涂鸦把 localStorage 撑爆

const ink = {
  ready: false, canvas: null, ctx: null,
  on: false, color: 'red',
  strokes: [], cur: null, history: [],
  key: '', w: 0, h: 0, dpr: 1,
};

function asPlane(p) {
  if (!p) return { cells: [], head: '', alive: true };
  return { cells: p.cells || [], head: p.head, alive: p.alive !== false };
}

function inkKeyOf(kind, id) { return id ? INK_PREFIX + kind + ':' + id : ''; }
function inkColorOf(id) { return INK_COLORS[id] || INK_COLORS.red; }

function inkInit() {
  const cv = $('ink-enemy');
  if (!cv || typeof cv.getContext !== 'function') return; // 老浏览器：划线不可用，其余照常
  ink.canvas = cv;
  try { ink.ctx = cv.getContext('2d'); } catch (e) { ink.ctx = null; }
  if (!ink.ctx) return;
  ink.ready = true;

  cv.addEventListener('pointerdown', inkDown);
  cv.addEventListener('pointermove', inkMove);
  cv.addEventListener('pointerup', inkUp);
  cv.addEventListener('pointercancel', inkCancel);
  cv.addEventListener('contextmenu', (e) => { if (ink.on) e.preventDefault(); });

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => inkResize()).observe(cv.parentElement || cv);
  }
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('resize', () => inkResize());
    window.addEventListener('orientationchange', () => setTimeout(inkResize, 150));
  }
  inkResize();
}

// 画布尺寸跟着棋盘走：棋盘由 --cell 决定，媒体查询一变就要重算
function inkResize() {
  if (!ink.ready) return;
  const layer = ink.canvas.parentElement;
  if (!layer) return;
  let w = 0;
  let h = 0;
  if (typeof layer.getBoundingClientRect === 'function') {
    const r = layer.getBoundingClientRect();
    w = Math.round(r.width);
    h = Math.round(r.height);
  }
  if (!w || !h) { w = layer.clientWidth || 0; h = layer.clientHeight || 0; }
  if (!w || !h) return;

  const dpr = Math.min(3, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
  if (w === ink.w && h === ink.h && dpr === ink.dpr) return;
  ink.w = w; ink.h = h; ink.dpr = dpr;
  ink.canvas.width = Math.round(w * dpr);
  ink.canvas.height = Math.round(h * dpr);
  inkRedraw();
}

function inkPoint(e) {
  const r = ink.canvas.getBoundingClientRect();
  const w = r.width || 1;
  const h = r.height || 1;
  const x = Math.min(1, Math.max(0, (e.clientX - r.left) / w));
  const y = Math.min(1, Math.max(0, (e.clientY - r.top) / h));
  return [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];
}

function inkDown(e) {
  if (!ink.on || !ink.ready) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  ink.cur = { c: ink.color, pts: [inkPoint(e)] };
  if (ink.canvas.setPointerCapture && e.pointerId !== undefined) {
    try { ink.canvas.setPointerCapture(e.pointerId); } catch (err) { /* 忽略 */ }
  }
  inkRedraw();
  e.preventDefault();
}

function inkMove(e) {
  if (!ink.on || !ink.cur) return;
  const p = inkPoint(e);
  const last = ink.cur.pts[ink.cur.pts.length - 1];
  // 1.2px 以内不记点：手指抖动不该画出毛刺，也能压住点数
  if (Math.abs(p[0] - last[0]) * (ink.w || 400) < 1.2 &&
      Math.abs(p[1] - last[1]) * (ink.h || 400) < 1.2) return;
  ink.cur.pts.push(p);
  if (ink.cur.pts.length > INK_MAX_POINTS) ink.cur.pts.shift();
  inkRedraw();
  e.preventDefault();
}

function inkUp(e) {
  if (!ink.cur) return;
  const s = ink.cur;
  ink.cur = null;
  if (s.pts && s.pts.length) {
    inkPushHistory();
    ink.strokes.push(s);
    inkSave();
  }
  inkRedraw();
  inkRefresh();
  if (e && e.cancelable) e.preventDefault();
}

function inkCancel() {
  if (!ink.cur) return;
  ink.cur = null;
  inkRedraw();
}

function inkPushHistory() {
  ink.history.push(JSON.stringify(ink.strokes));
  if (ink.history.length > 20) ink.history.shift();
}

function inkDrawStroke(ctx, s, w, h) {
  const pts = s && s.pts;
  if (!pts || !pts.length) return;
  const lw = Math.max(2, Math.min(3.6, w / 105));
  ctx.strokeStyle = inkColorOf(s.c);
  ctx.fillStyle = ctx.strokeStyle;
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0] * w, pts[0][1] * h, lw * 0.55, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(pts[0][0] * w, pts[0][1] * h);
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    ctx.quadraticCurveTo(a[0] * w, a[1] * h, ((a[0] + b[0]) / 2) * w, ((a[1] + b[1]) / 2) * h);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last[0] * w, last[1] * h);
  ctx.stroke();
}

function inkRedraw() {
  if (!ink.ready || !ink.ctx) return;
  const ctx = ink.ctx;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ink.canvas.width, ink.canvas.height);
  if (!ink.w || !ink.h) return;
  ctx.setTransform(ink.dpr, 0, 0, ink.dpr, 0, 0);
  for (const s of ink.strokes) inkDrawStroke(ctx, s, ink.w, ink.h);
  if (ink.cur) inkDrawStroke(ctx, ink.cur, ink.w, ink.h);
}

function inkSetMode(on) {
  const next = !!on && ink.ready;
  ink.on = next;
  if (!next) ink.cur = null;
  if (ink.canvas) ink.canvas.classList.toggle('on', next);
  const board = $('board-enemy');
  if (board) board.classList.toggle('inking', next);
  inkRefresh();
}

function inkUndo() {
  if (!ink.history.length) return;
  try { ink.strokes = JSON.parse(ink.history.pop()); } catch (e) { ink.strokes = []; }
  ink.cur = null;
  inkSave();
  inkRedraw();
  inkRefresh();
}

function inkClear() {
  if (!ink.strokes.length) return;
  inkPushHistory(); // 清错了还能撤销回来
  ink.strokes = [];
  ink.cur = null;
  inkSave();
  inkRedraw();
  inkRefresh();
}

function inkRefresh() {
  const n = ink.strokes.length;
  const undo = $('ink-undo');
  const clear = $('ink-clear');
  const toggle = $('ink-toggle');
  if (undo) undo.disabled = !ink.history.length;
  if (clear) clear.disabled = !n;
  if (toggle) {
    toggle.classList.toggle('on', ink.on);
    if (toggle.setAttribute) toggle.setAttribute('aria-pressed', ink.on ? 'true' : 'false');
    const txt = $('ink-toggle-txt');
    if (txt) txt.textContent = ink.on ? '划线中' : '划线';
  }
  document.querySelectorAll('.ink-sw').forEach((b) => {
    b.classList.toggle('on', b.dataset.color === ink.color);
  });
  inkHint();
}

function inkHint() {
  const el = $('ink-hint');
  if (!el) return;
  const r = state.room;
  const over = (r && (r.state === 'done' || r.finished)) || !!(state.solo && state.solo.finished);
  let text = '';
  let cls = 'ink-hint';
  if (ink.on) {
    text = '划线中：点格子不会开火，画完再点一次「划线中」退出（Esc）';
    cls += ' on';
  } else if (over) {
    text = '已亮牌：对方的飞机位置已经标在图上';
  } else if (ink.strokes.length) {
    text = `已标记 ${ink.strokes.length} 笔（仅自己可见，刷新不丢）`;
  }
  el.textContent = text;
  el.className = cls;
  el.hidden = !text;
}

// 工具条只在「有一局可看」时出现；离开房间顺手退出划线模式
function inkSyncChrome() {
  const live = !!state.room || !!state.solo;
  const tools = $('ink-tools');
  if (tools) tools.hidden = !live;
  if (!live && ink.on) inkSetMode(false);
  inkRefresh();
}

function inkSetContext(key) {
  key = key || '';
  if (key === ink.key) return;
  ink.key = key;
  ink.strokes = key ? inkLoad(key) : [];
  ink.cur = null;
  ink.history = [];
  inkRedraw();
  inkRefresh();
}

function inkLoad(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const data = JSON.parse(raw);
    const list = Array.isArray(data) ? data : (data && Array.isArray(data.strokes) ? data.strokes : []);
    const out = [];
    let total = 0;
    for (const s of list) {
      if (!s || typeof s.c !== 'string' || !INK_COLORS[s.c] || !Array.isArray(s.pts)) continue;
      const pts = [];
      for (const p of s.pts) {
        if (!Array.isArray(p) || p.length < 2) continue;
        const x = Number(p[0]);
        const y = Number(p[1]);
        if (!isFinite(x) || !isFinite(y)) continue;
        pts.push([Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))]);
        total += 1;
        if (total >= INK_MAX_POINTS) break;
      }
      if (pts.length) out.push({ c: s.c, pts });
      if (total >= INK_MAX_POINTS) break;
    }
    return out;
  } catch (e) { return []; }
}

function inkSave() {
  if (!ink.key) return;
  try {
    if (!ink.strokes.length) {
      localStorage.removeItem(ink.key);
      inkUnindex(ink.key);
      return;
    }
    localStorage.setItem(ink.key, JSON.stringify({ v: 1, strokes: ink.strokes }));
    inkIndex(ink.key);
  } catch (e) { /* 隐身模式 / 空间满：还能画，只是不持久 */ }
}

function inkIndexList() {
  try {
    const raw = localStorage.getItem(INK_INDEX);
    const v = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(v)) return [];
    return v.filter((k) => typeof k === 'string' && k.indexOf(INK_PREFIX) === 0);
  } catch (e) { return []; }
}

function inkIndex(key) {
  const list = inkIndexList().filter((k) => k !== key);
  list.push(key);
  while (list.length > INK_KEEP) {
    const drop = list.shift();
    try { localStorage.removeItem(drop); } catch (e) { /* 忽略 */ }
  }
  try { localStorage.setItem(INK_INDEX, JSON.stringify(list)); } catch (e) { /* 忽略 */ }
}

function inkUnindex(key) {
  const list = inkIndexList().filter((k) => k !== key);
  try { localStorage.setItem(INK_INDEX, JSON.stringify(list)); } catch (e) { /* 忽略 */ }
}

function inkBind() {
  const toggle = $('ink-toggle');
  if (toggle) toggle.addEventListener('click', () => inkSetMode(!ink.on));
  const undo = $('ink-undo');
  if (undo) undo.addEventListener('click', inkUndo);
  const clear = $('ink-clear');
  if (clear) clear.addEventListener('click', inkClear);
  document.querySelectorAll('.ink-sw').forEach((b) => {
    b.addEventListener('click', () => {
      if (INK_COLORS[b.dataset.color]) ink.color = b.dataset.color;
      inkRefresh();
    });
  });
  document.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = ((e.target && e.target.tagName) || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (e.key === 'Escape' && ink.on) { inkSetMode(false); e.preventDefault(); return; }
    if ((e.key === 'p' || e.key === 'P') && (state.room || state.solo)) {
      inkSetMode(!ink.on);
      e.preventDefault();
    }
  });
}

// ---------------------------------------------------------------- 启动
buildBoard($('board-mine'), false);
buildBoard($('board-enemy'), true);
inkInit();
inkBind();
initNickModal();
initChat();
initTransport();
render();
initSegs();
loadSession();
setInterval(() => { if (state.room) applyDuelStatus(state.room); }, 1000);
