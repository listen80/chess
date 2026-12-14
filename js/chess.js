/**
 * 国际象棋 主控制器
 * - 人机（玩家执白）/ 双人两种模式；Canvas 渲染 + Pointer Events
 * - 终局：俘获对方国王，或待走方无子可动；兵抵达底线自动升变为后
 * - 搜索：HTTP 下走独立 Worker，file:// 或 Worker 异常回退主线程 Alpha-Beta
 */
import { init_map } from "./map.js";
import { Man } from "./Man.js";
import values from "./values.js";
import {
  kingSquare as rulesKingSquare,
  isSquareAttacked as rulesAttacked,
  isKingInCheck as rulesCheck,
  leavesKingInCheck as rulesLeavesCheck,
  legalPaces as rulesLegalPaces,
  legalMoveCount as rulesLegalCount
} from "./rules.js";
import { blip as endBlip } from "./sound.js";

var SIZE = 800;
var CELL = 100;

// 基础子力价值（走法排序 MVV-LVA 用）
var BASE_VALUE = { pawn: 100, knight: 320, bishop: 330, rook: 500, queen: 900, king: 0 };

// ---------- DOM ----------
var canvas = document.getElementById('board');
var ctx = canvas.getContext('2d');
canvas.width = SIZE;
canvas.height = SIZE;

var statusEl = document.getElementById('status');
var titleEl = document.getElementById('title');
var endEl = document.getElementById('end');
var endTitleEl = document.getElementById('end-title');
var endDescEl = document.getElementById('end-desc');
var promoteEl = document.getElementById('promote');
var promoteBtnsEl = document.getElementById('promote-btns');
var capturedEl = document.getElementById('captured');

// ---------- 状态 ----------
var audio = {};
var imgs = {};
var mans = {};
var map = null;
var preman = null;
var myturn = true;        // true = 白方走子
var pvp = false;
var over = false;
var aiThinking = false;
var token = 0;            // 代次令牌：重开后丢弃在途 AI 结果
var aiWorker = null;
var aiCallback = null;
var pendingPromote = null;   // 升变待选：{ man, eat }
var history = [];            // 走子历史栈，供悔棋回退
var reps = {};               // 局面指纹 -> 出现次数（含待走方）
var ep = null;               // 过路兵目标：{ x, y, capX, capY, side }，无则 null

globalThis.mans = mans;
globalThis.ep = ep;

// ---------- 素材加载 ----------
function loadAudio(fn) {
  var arr = ['fail', 'check', 'eat', 'move'];
  var done = false;
  function finish() { if (done) return; done = true; fn && fn(); }
  arr.forEach(function (key) {
    var t = document.createElement('audio');
    t.preload = 'auto';
    var settled = false;
    var settle = function () {
      if (settled) return;
      settled = true;
      audio[key] = function () { t.play().catch(function () {}); };
      finish();
    };
    t.addEventListener('canplaythrough', settle);
    t.addEventListener('error', settle);
    t.src = 'audio/' + key + '.ogg';
  });
  setTimeout(finish, 1200);
}

function loadImage(fn) {
  var imgsList = [
    'black_rook', 'black_knight', 'black_bishop', 'black_queen', 'black_king', 'black_pawn',
    'white_pawn', 'white_rook', 'white_knight', 'white_bishop', 'white_queen', 'white_king'
  ];
  var pending = imgsList.length;
  var done = false;
  function finish() { if (done) return; done = true; fn && fn(); }
  function one() { pending--; if (pending <= 0) finish(); }
  imgsList.forEach(function (key) {
    var img = document.createElement('img');
    imgs[key] = img;
    img.onload = one;
    img.onerror = one;
    img.src = 'images/' + key + '_3.png';
  });
  setTimeout(finish, 1500);
}

// ---------- 局面构建 ----------
function clone2Arr(arr) {
  var a = [];
  for (var x in arr) a.push(arr[x].slice());
  return a;
}

function buildGame() {
  map = clone2Arr(init_map);
  mans = {};
  globalThis.mans = mans;
  globalThis.map = map;
  preman = null;
  myturn = true;
  over = false;
  aiThinking = false;
  history = [];
  reps = {};
  ep = null;
  globalThis.ep = ep;

  for (var y = 0; y < 8; y++) {
    for (var x = 0; x < 8; x++) {
      var key = map[y][x];
      if (key) {
        var info = key.split('_');
        var man = new Man({
          x: x, y: y,
          my: info[0] === 'white',
          type: info[1],
          img: imgs[info[0] + '_' + info[1]],
          key: key
        });
        mans[key] = man;
      }
    }
  }
  reps[positionKey()] = 1;
  renderCaptured();
  draw();
}

// 局面指纹：待走方 + 全盘 key；用于三次重复判和
function positionKey() {
  var parts = [myturn ? 'w' : 'b', ep ? ('ep' + ep.x + ',' + ep.y) : '-'];
  for (var y = 0; y < 8; y++) {
    for (var x = 0; x < 8; x++) parts.push(map[y][x] || '.');
  }
  return parts.join('|');
}

function recordPosition() {
  var k = positionKey();
  reps[k] = (reps[k] || 0) + 1;
  if (reps[k] >= 3) endGame('draw', 'repetition');
}

function decPosition() {
  var k = positionKey();
  if (reps[k]) { reps[k]--; if (reps[k] <= 0) delete reps[k]; }
}

function pushHistory(man, from, to, captured, capturedKey, promo, epCap, epFrom, castleRook, rookFrom, rookTo) {
  history.push({ man: man, from: from, to: to, captured: captured, capturedKey: capturedKey, promo: promo, epCap: epCap, epFrom: epFrom, castleRook: castleRook, rookFrom: rookFrom, rookTo: rookTo, epBefore: ep });
}

// 一步走完后刷新过路兵标记：只有刚双步进的兵留下可被吃过的空格
function updateEp(man, fromY, toY) {
  if (man.type === 'pawn' && Math.abs(toY - fromY) === 2) {
    var midY = (fromY + toY) / 2;
    ep = { x: man.x, y: midY, capX: man.x, capY: toY, side: man.my ? 1 : -1 };
  } else {
    ep = null;
  }
  globalThis.ep = ep;
}

// ---------- 选子 / 走子 ----------
function select(man) {
  if (preman) preman.uncheck();
  preman = man;
  man.paces = legalPaces(man);
  man.checked = true;
}

function unselect() {
  if (preman) preman.uncheck();
  preman = null;
}

function aftergo() {
  myturn = !myturn;
  unselect();
}

// ---------- 升变 ----------
var PROMO_TYPES = [
  { type: 'queen', label: '后' },
  { type: 'rook', label: '车' },
  { type: 'knight', label: '马' },
  { type: 'bishop', label: '象' }
];

var PIECE_LETTER = { pawn: '', rook: 'R', knight: 'N', bishop: 'B', queen: 'Q', king: 'K' };
var PIECE_CN = { queen: '后', rook: '车', bishop: '象', knight: '马', pawn: '兵', king: '王' };

function sq(x, y) { return 'abcdefgh'[x] + (8 - y); }

// 单步记谱：兵种字母 + 吃子 x + 目标格 + 升变后缀
function moveNotation(e) {
  if (e.castleRook) return e.rookFrom[0] === 7 ? 'O-O' : 'O-O-O';
  var letter = PIECE_LETTER[e.promo ? 'pawn' : e.man.type] || '';
  var cap = e.captured ? 'x' : '';
  var promo = e.promo ? '=' + PIECE_LETTER[e.man.type] : '';
  return letter + cap + sq(e.to[0], e.to[1]) + promo;
}

// 按当前历史栈汇总双方吃子（悔棋后同步回退）
function collectCaptured() {
  var by = { white: [], black: [] };
  history.forEach(function (e) {
    var cap = e.captured || e.epCap;
    if (cap) by[e.man.my ? 'white' : 'black'].push(PIECE_CN[cap.type] || '?');
  });
  return by;
}

function renderCaptured() {
  if (!capturedEl) return;
  var by = collectCaptured();
  var fmt = function (arr) { return arr.length ? arr.join(' ') : '—'; };
  capturedEl.textContent = '白吃: ' + fmt(by.white) + ' 黑吃: ' + fmt(by.black);
}

function exportRecord() {
  if (!history.length) return;
  var lines = ['国际象棋棋谱', '共 ' + history.length + ' 手', ''];
  for (var i = 0; i < history.length; i += 2) {
    var w = history[i], b = history[i + 1];
    lines.push((i / 2 + 1) + '. ' + moveNotation(w) + (b ? ' ' + moveNotation(b) : ''));
  }
  var by = collectCaptured();
  lines.push('', '白方吃子: ' + (by.white.join(' ') || '无'), '黑方吃子: ' + (by.black.join(' ') || '无'));
  var blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'chess-record.txt';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(a.href);
}

function reachedPromotion(man) {
  var reach = man.my ? 0 : 7;
  return man.type === 'pawn' && man.y === reach;
}

function applyPromotion(man, type) {
  var color = man.my ? 'white' : 'black';
  man.type = type;
  man.img = imgs[color + '_' + type];
  man.key = color + '_' + type + '_promo';
  man.values = man.my ? values[type] : values[type].slice().reverse();
  map[man.y][man.x] = man.key;
}

// AI 侧固定升后
function maybePromote(man) {
  if (reachedPromotion(man)) applyPromotion(man, 'queen');
}

function openPromote(man) {
  var color = man.my ? 'white' : 'black';
  promoteBtnsEl.innerHTML = '';
  PROMO_TYPES.forEach(function (p) {
    var b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', p.label);
    var img = document.createElement('img');
    img.src = 'images/' + color + '_' + p.type + '_3.png';
    img.alt = p.label;
    b.appendChild(img);
    b.addEventListener('click', function () { choosePromotion(p.type); });
    promoteBtnsEl.appendChild(b);
  });
  promoteEl.classList.remove('hidden');
}

function choosePromotion(type) {
  if (!pendingPromote) return;
  var man = pendingPromote.man;
  var eat = pendingPromote.eat;
  var from = pendingPromote.from;
  var capMan = pendingPromote.capMan;
  var capKey = pendingPromote.capKey;
  var promo = pendingPromote.promo;
  pendingPromote = null;
  promoteEl.classList.add('hidden');
  applyPromotion(man, type);
  pushHistory(man, from, [man.x, man.y], capMan, capKey, promo);
  finishMove(man, eat, from[1], man.y);
}

function finishMove(man, eat, fromY, toY) {
  updateEp(man, fromY, toY);
  aftergo();
  if (eat) audio.eat && audio.eat(); else audio.move && audio.move();
  draw();
  renderCaptured();
  recordPosition();
  checkEnd();
  if (!over) {
    var checked = isKingInCheck(myturn);
    if (checked) audio.check && audio.check();
    setStatus('play', checked);
  }
  // 人机模式下玩家执白，白方走后由 AI（黑方）应招
  if (!over && !pvp && man.my) aiPlay();
}

function move(man, y, x) {
  var fx = man.x, fy = man.y;
  var pace = null;
  for (var i = 0; i < man.paces.length; i++) {
    if (man.paces[i].y === y && man.paces[i].x === x) { pace = man.paces[i]; break; }
  }
  var capKey = map[y][x];
  var capMan = capKey ? mans[capKey] : null;
  var epCap = null, epFrom = null;
  var castleRook = null, rookFrom = null, rookTo = null;
  // 过路兵：被吃兵不在目标格，而在斜后方 capX/capY
  if (pace && pace.ep) {
    var epKey = map[pace.capY][pace.capX];
    epCap = epKey ? mans[epKey] : null;
    epFrom = [pace.capX, pace.capY];
    if (epCap) {
      map[pace.capY][pace.capX] = null;
      delete mans[epCap.key];
    }
    capKey = null; capMan = null;
  }
  var eat = man.goto(y, x);
  // 王车易位：王到位后把对应车挪到易位侧
  if (pace && pace.castle) {
    var rk = map[pace.rookFrom[1]][pace.rookFrom[0]];
    castleRook = rk ? mans[rk] : null;
    rookFrom = pace.rookFrom.slice();
    rookTo = pace.rookTo.slice();
    if (castleRook) castleRook.goto(rookTo[1], rookTo[0]);
  }
  if (reachedPromotion(man)) {
    var promo = { type: man.type, img: man.img, key: man.key, values: man.values };
    man.uncheck();
    preman = null;
    pendingPromote = { man: man, from: [fx, fy], eat: eat, capMan: capMan, capKey: capKey, promo: promo, epCap: epCap, epFrom: epFrom };
    openPromote(man);
    draw();
    return;
  }
  pushHistory(man, [fx, fy], [x, y], capMan, capKey, null, epCap, epFrom, castleRook, rookFrom, rookTo);
  finishMove(man, eat, fy, y);
}

// ---------- 将军 / 合法着法（薄封装，纯逻辑在 rules.js） ----------
function kingSquare(sideMy) { return rulesKingSquare(map, mans, sideMy); }
function isSquareAttacked(y, x, byMy) { return rulesAttacked(map, mans, byMy, y, x); }
function isKingInCheck(sideMy) { return rulesCheck(map, mans, sideMy); }
function leavesKingInCheck(man, ty, tx) { return rulesLeavesCheck(map, mans, man, ty, tx); }
function legalPaces(man) { return rulesLegalPaces(map, mans, man); }
function legalMoveCount(sideMy) { return rulesLegalCount(map, mans, sideMy); }

function checkEnd() {
  var wk = kingSquare(true);
  var bk = kingSquare(false);
  if (!bk) return endGame(wk ? 'white' : 'draw', 'capture');
  if (!wk) return endGame(bk ? 'black' : 'draw', 'capture');

  var toMove = myturn;
  var count = legalMoveCount(toMove);
  if (count === 0) {
    // 被将军且无棋可走 = 将死；未被将军而无子可动 = 困毙（和棋）
    if (isKingInCheck(toMove)) return endGame(toMove ? 'black' : 'white', 'checkmate');
    return endGame('draw', 'stalemate');
  }
  return null;
}

// ---------- 渲染 ----------
function draw() {
  ctx.clearRect(0, 0, SIZE, SIZE);
  if (!map) return;
  for (var y = 0; y < 8; y++) {
    for (var x = 0; x < 8; x++) {
      ctx.fillStyle = (y ^ x) % 2 ? '#222' : '#fff';
      ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
      var z = map[y][x];
      if (z) {
        var man = mans[z];
        if (!man) continue;
        if (man.checked) {
          ctx.beginPath();
          ctx.lineWidth = 4;
          ctx.strokeStyle = 'lime';
          ctx.arc(x * CELL + 50, y * CELL + 50, 40, 0, Math.PI * 2);
          ctx.closePath();
          ctx.stroke();
        }
        if (man.img) ctx.drawImage(man.img, x * CELL + 18, y * CELL + 18, 64, 64);
      }
    }
  }
  if (preman) {
    for (var i = 0; i < preman.paces.length; i++) {
      var p = preman.paces[i];
      ctx.beginPath();
      ctx.lineWidth = 4;
      ctx.fillStyle = 'lime';
      ctx.arc(p.x * CELL + 50, p.y * CELL + 50, 8, 0, Math.PI * 2);
      ctx.closePath();
      ctx.stroke();
    }
  }
}

// ---------- 搜索（Alpha-Beta，主线程兜底） ----------
function getValue(my) {
  var val = 0;
  for (var y = 0; y < 8; y++) {
    for (var x = 0; x < 8; x++) {
      var z = map[y][x];
      if (z) {
        var man = mans[z];
        var v = man.valueAt(y, x);
        val += man.my === my ? v : -v;
      }
    }
  }
  return val;
}

function getMans(my) {
  var mymans = [];
  for (var y = 0; y < 8; y++) {
    for (var x = 0; x < 8; x++) {
      var z = map[y][x];
      if (z && mans[z].my === my) mymans.push(mans[z]);
    }
  }
  return mymans;
}

function getAlphaBeta(A, B, depth, my) {
  var val, bestpace;
  var mymans = getMans(my);
  for (var i in mymans) {
    var man = mymans[i];
    // 走法排序：吃子按 MVV-LVA 优先，与 Worker 搜索一致
    // 兜底搜索的着法回传不带过路兵 / 易位标记，这类着法不纳入 AI 候选
    var rawPaces = man.pace().filter(function (p) { return !p.ep && !p.castle; });
    var paces = rawPaces.map(function (p) {
      var z = map[p.y][p.x];
      var target = z ? mans[z] : null;
      var s = target ? (BASE_VALUE[target.type] || 0) * 10 - (BASE_VALUE[man.type] || 0) : 0;
      return { p: p, s: s };
    });
    paces.sort(function (a, b) { return b.s - a.s; });
    for (var t in paces) {
      var pace = paces[t].p;
      var ox = man.x, oy = man.y;
      var eat = man.goto(pace.y, pace.x);
      // 送将着法不入搜索
      if (isKingInCheck(my)) {
        man.goto(oy, ox);
        map[pace.y][pace.x] = eat;
        continue;
      }
      if (depth > 1) {
        var best = getAlphaBeta(-B, -A, depth - 1, !my);
        val = best ? -best.val : 9999;
      } else {
        val = getValue(my);
      }
      man.goto(oy, ox);
      map[pace.y][pace.x] = eat;

      if (val >= B) return { key: man.key, x: pace.y, y: pace.x, value: B };
      if (val > A) {
        A = val;
        bestpace = { key: man.key, y: pace.y, x: pace.x, val: val };
      }
    }
  }
  return bestpace;
}

// ---------- AI ----------
function ensureWorker() {
  if (aiWorker) return;
  aiWorker = new Worker('js/worker.js');
  aiWorker.onmessage = function (e) {
    var cb = aiCallback;
    aiCallback = null;
    cb && cb(e.data);
  };
  aiWorker.onerror = function () {
    var cb = aiCallback;
    aiCallback = null;
    // Worker 异常回退主线程同步搜索
    cb && cb(getAlphaBeta(-9999, 9999, 3, false));
  };
}

function aiPlay() {
  aiThinking = true;
  setStatus('thinking');
  var myToken = token;

  var apply = function (best) {
    if (myToken !== token || over) { aiThinking = false; return; }
    aiThinking = false;
    if (!best || !mans[best.key]) { draw(); return; }
    var man = mans[best.key];
    var fx = man.x, fy = man.y;
    var capKey = map[best.y][best.x];
    var capMan = capKey ? mans[capKey] : null;
    var promo = man.type === 'pawn' && reachedPromotion(man)
      ? { type: man.type, img: man.img, key: man.key, values: man.values }
      : null;
    var eat = man.goto(best.y, best.x);
    maybePromote(man);
    pushHistory(man, [fx, fy], [best.x, best.y], capMan, capKey, promo);
    updateEp(man, fy, best.y);
    aftergo();
    if (eat) audio.eat && audio.eat(); else audio.move && audio.move();
    draw();
    renderCaptured();
    recordPosition();
    checkEnd();
    if (!over) {
      var checked = isKingInCheck(myturn);
      if (checked) audio.check && audio.check();
      setStatus('play', checked);
    }
  };

  var data = { map: clone2Arr(map), depth: 3, my: false };
  if (location.protocol === 'file:') {
    setTimeout(function () { apply(getAlphaBeta(-9999, 9999, 3, false)); }, 10);
    return;
  }
  ensureWorker();
  aiCallback = apply;
  aiWorker.postMessage(data);
}

// ---------- 流程 ----------
function setStatus(kind, checked) {
  statusEl.className = 'status';
  if (kind === 'thinking') {
    statusEl.classList.add('thinking');
    statusEl.textContent = 'AI 思考中…';
  } else if (kind === 'play') {
    var base = pvp ? (myturn ? '轮到白方' : '轮到黑方') : '轮到你（白）';
    statusEl.textContent = checked ? base + ' · 被将军！' : base;
  } else if (kind === 'over') {
    statusEl.classList.add('over');
  } else {
    statusEl.textContent = '国际象棋';
  }
}

function startGame(usePvp) {
  token++;
  pvp = usePvp;
  buildGame();
  pendingPromote = null;
  promoteEl.classList.add('hidden');
  titleEl.classList.add('hidden');
  endEl.classList.add('hidden');
  setStatus('play');
}

function endGame(winner, reason) {
  if (over) return;
  over = true;
  aiThinking = false;
  pendingPromote = null;
  promoteEl.classList.add('hidden');
  setStatus('over');
  var title, desc;
  if (winner === 'draw') {
    title = '平局';
    desc = reason === 'stalemate' ? '无子可动，困毙和棋。'
      : reason === 'repetition' ? '三次重复局面，判和。'
      : '双方均无胜算。';
  } else if (winner === 'white') {
    title = pvp ? '白方胜利' : '你赢了！';
    desc = reason === 'checkmate' ? '白方将死黑方。' : reason === 'capture' ? '白方俘获对方国王。' : '白方获胜。';
  } else {
    title = pvp ? '黑方胜利' : 'AI 获胜';
    desc = reason === 'checkmate' ? '黑方将死白方。' : reason === 'capture' ? '黑方俘获对方国王。' : '对方获胜，再来一局扳回来。';
  }
  endTitleEl.textContent = title;
  endDescEl.textContent = desc;
  statusEl.textContent = title;
  endEl.classList.remove('hidden');

  // 终局音：双人一方胜奏胜音；人机按玩家视角判胜 / 负；和棋奏平和音
  if (winner === 'draw') endBlip('draw');
  else if (pvp || winner === 'white') endBlip('win');
  else endBlip('lose');
}

function backToTitle() {
  token++;
  over = true;
  aiThinking = false;
  pendingPromote = null;
  promoteEl.classList.add('hidden');
  endEl.classList.add('hidden');
  titleEl.classList.remove('hidden');
  setStatus('');
}

// 悔棋：人机撤 AI 一步 + 玩家一步；双人撤一步
function undo() {
  if (aiThinking || pendingPromote || !history.length) return;
  undoOne();
  if (!pvp && history.length) undoOne();
  over = false;
  preman = null;
  pendingPromote = null;
  promoteEl.classList.add('hidden');
  endEl.classList.add('hidden');
  draw();
  renderCaptured();
  setStatus('play');
}

function undoOne() {
  var e = history.pop();
  if (!e) return;
  decPosition();
  var man = e.man;
  map[e.to[1]][e.to[0]] = null;
  if (e.captured) {
    e.captured.x = e.to[0];
    e.captured.y = e.to[1];
    mans[e.captured.key] = e.captured;
    map[e.to[1]][e.to[0]] = e.capturedKey;
  }
  if (e.epCap) {
    mans[e.epCap.key] = e.epCap;
    map[e.epFrom[1]][e.epFrom[0]] = e.epCap.key;
  }
  if (e.castleRook) {
    e.castleRook.x = e.rookFrom[0];
    e.castleRook.y = e.rookFrom[1];
    map[e.rookTo[1]][e.rookTo[0]] = null;
    map[e.rookFrom[1]][e.rookFrom[0]] = e.castleRook.key;
  }
  man.x = e.from[0];
  man.y = e.from[1];
  if (e.promo) {
    man.type = e.promo.type;
    man.img = e.promo.img;
    man.key = e.promo.key;
    man.values = e.promo.values;
  }
  map[e.from[1]][e.from[0]] = man.key;
  ep = e.epBefore || null;
  globalThis.ep = ep;
  myturn = man.my;
}

// ---------- 输入 ----------
canvas.addEventListener('pointerdown', function (e) {
  e.preventDefault();
  if (over) return;
  if (pendingPromote) return;
  if (!pvp && myturn !== true) return;

  var rect = canvas.getBoundingClientRect();
  var x = Math.floor((e.clientX - rect.left) / rect.width * 8);
  var y = Math.floor((e.clientY - rect.top) / rect.height * 8);
  if (y < 0 || y > 7 || x < 0 || x > 7) return;

  var z = map[y][x];
  var clicked = z ? mans[z] : null;

  if (preman) {
    if (clicked === preman) {
      unselect();
    } else if (clicked && clicked.my === myturn) {
      select(clicked);
    } else if (preman.ablego(y, x)) {
      move(preman, y, x);
      return;
    } else {
      audio.fail && audio.fail();
    }
    draw();
  } else if (clicked && clicked.my === myturn) {
    select(clicked);
    draw();
  }
});

document.getElementById('mode-ai').addEventListener('click', function () { startGame(false); });
document.getElementById('mode-pvp').addEventListener('click', function () { startGame(true); });
document.getElementById('again').addEventListener('click', function () { startGame(pvp); });
document.getElementById('restart').addEventListener('click', function () { startGame(pvp); });
document.getElementById('undo').addEventListener('click', undo);
document.getElementById('export').addEventListener('click', exportRecord);
document.getElementById('back-title').addEventListener('click', backToTitle);

// ---------- 启动 ----------
loadAudio(function () {
  loadImage(function () {
    // 图片解码晚于首帧时补绘一次
    Object.keys(imgs).forEach(function (k) {
      var img = imgs[k];
      if (!img.complete) img.addEventListener('load', draw);
    });
    setTimeout(draw, 300);
  });
});
