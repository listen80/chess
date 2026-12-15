/**
 * 国际象棋 纯逻辑引擎（不接触 DOM，主线程兜底与 Worker 共用同一份实现）
 * 包含：走法生成（含过路兵 ep / 王车易位）、攻击与将军判定、局面评估、
 *       Alpha-Beta 搜索、置换表（TT）、迭代加深（IID）。
 *
 * 坐标约定：map[y][x]，x∈[0,7] 列，y∈[0,7] 行；my=true 为白（y 向 0 推进）。
 * 棋子 key 形如 `white_rook` / `black_queen`。
 */
import values from './values.js';
import { defaultRights, updateRights } from './rules.js';

export const BASE_VALUE = {
  pawn: 100, knight: 320, bishop: 330, rook: 500, queen: 900, king: 0,
};

const MATE = 100000;

function cloneMap(map) {
  return map.map(function (r) { return r.slice(); });
}

/** 由平面 map、ep 快照与易位权构造内部局面；mans 字典按 key 索引棋子对象 */
export function buildPosition(map, ep, rights) {
  const pos = {
    map: cloneMap(map), mans: {},
    ep: ep ? Object.assign({}, ep) : null,
    rights: rights ? Object.assign({}, rights) : defaultRights(),
  };
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const raw = pos.map[y][x];
      if (!raw) continue;
      const info = raw.split('_');
      const my = info[0] === 'white';
      const type = info[1];
      // 同型棋子可能共用同一棋种串（如多个 pawn），按格补唯一键，避免 mans 字典互相覆盖
      const key = pos.mans[raw] ? raw + '@' + y + ',' + x : raw;
      const man = {
        key: key, type: type, my: my, x: x, y: y,
        values: my ? values[type] : values[type].slice().reverse(),
      };
      man.valueAt = function (yy, xx) { return man.values[yy][xx]; };
      pos.mans[key] = man;
      pos.map[y][x] = key;
    }
  }
  return pos;
}

function manAt(pos, y, x) {
  const k = pos.map[y][x];
  return k ? pos.mans[k] : null;
}

function inB(y, x) { return y >= 0 && y <= 7 && x >= 0 && x <= 7; }

// ---------- 走法生成 ----------

// 滑动子沿八个方向走格；吃到敌子纳入并止步，友子止步
function walk(pos, man, dirs, out) {
  for (let d = 0; d < dirs.length; d++) {
    const dy = dirs[d][0], dx = dirs[d][1];
    let y = man.y + dy, x = man.x + dx;
    while (inB(y, x)) {
      const m = manAt(pos, y, x);
      if (!m) {
        out.push({ x: x, y: y });
      } else {
        if (m.my !== man.my) out.push({ x: x, y: y });
        break;
      }
      y += dy; x += dx;
    }
  }
}

// 不含 ep / 易位的基础走法（用于攻击检测与普通候选）
function plainPaces(pos, man) {
  const out = [];
  const { y, x, my, type } = man;
  if (type === 'rook') {
    walk(pos, man, [[1, 0], [-1, 0], [0, 1], [0, -1]], out);
  } else if (type === 'bishop') {
    walk(pos, man, [[1, 1], [1, -1], [-1, 1], [-1, -1]], out);
  } else if (type === 'queen') {
    walk(pos, man, [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]], out);
  } else if (type === 'knight') {
    const jumps = [[-2, 1], [-1, 2], [1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1]];
    for (let i = 0; i < jumps.length; i++) {
      const yy = y + jumps[i][0], xx = x + jumps[i][1];
      if (!inB(yy, xx)) continue;
      const m = manAt(pos, yy, xx);
      if (!m || m.my !== my) out.push({ x: xx, y: yy });
    }
  } else if (type === 'king') {
    const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]];
    for (let i = 0; i < dirs.length; i++) {
      const yy = y + dirs[i][0], xx = x + dirs[i][1];
      if (!inB(yy, xx)) continue;
      const m = manAt(pos, yy, xx);
      if (!m || m.my !== my) out.push({ x: xx, y: yy });
    }
  } else if (type === 'pawn') {
    const dir = my ? -1 : 1;
    const startRow = my ? 6 : 1;
    const lastRank = my ? 0 : 7;
    // 直进
    const fy = y + dir;
    if (inB(fy, x) && !manAt(pos, fy, x)) {
      out.push({ x: x, y: fy, promote: fy === lastRank });
      if (y === startRow && !manAt(pos, y + dir * 2, x)) {
        out.push({ x: x, y: y + dir * 2 });
      }
    }
    // 斜吃
    for (const sx of [-1, 1]) {
      const yy = y + dir, xx = x + sx;
      if (!inB(yy, xx)) continue;
      const m = manAt(pos, yy, xx);
      if (m && m.my !== my) out.push({ x: xx, y: yy, promote: yy === lastRank });
    }
    // 过路兵：对手上一手双步进兵，越过的空格在 ep.y，被吃兵在 ep.capY
    const ep = pos.ep;
    if (ep && ep.side !== (my ? 1 : -1) &&
      ((my && y === 4) || (!my && y === 5)) && Math.abs(x - ep.x) === 1) {
      out.push({ x: ep.x, y: ep.y, ep: true, capX: ep.x, capY: ep.capY });
    }
  }
  return out;
}

function isSquareAttacked(pos, byMy, y, x) {
  for (const key in pos.mans) {
    const m = pos.mans[key];
    if (m.my !== byMy) continue;
    const paces = plainPaces(pos, m);
    for (let i = 0; i < paces.length; i++) {
      if (paces[i].y === y && paces[i].x === x) return true;
    }
  }
  return false;
}

function kingSquare(pos, sideMy) {
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const m = manAt(pos, y, x);
      if (m && m.my === sideMy && m.type === 'king') return { y: y, x: x };
    }
  }
  return null;
}

function isKingInCheck(pos, sideMy) {
  const k = kingSquare(pos, sideMy);
  if (!k) return false;
  return isSquareAttacked(pos, !sideMy, k.y, k.x);
}

// 王车易位：王与车仍在初始位、中间空、王当前/途经/落点不受攻，且仍保有对应易位权
function castlePaces(pos, man) {
  const out = [];
  if (man.type !== 'king') return out;
  const row = man.my ? 7 : 0;
  if (man.y !== row || man.x !== 4) return out;
  if (isKingInCheck(pos, man.my)) return out;
  const enemy = !man.my;
  const rights = pos.rights || defaultRights();
  const canK = man.my ? rights.whiteK : rights.blackK;
  const canQ = man.my ? rights.whiteQ : rights.blackQ;

  const rookK = manAt(pos, row, 7);
  if (canK && rookK && rookK.my === man.my && rookK.type === 'rook' &&
    !manAt(pos, row, 5) && !manAt(pos, row, 6) &&
    !isSquareAttacked(pos, enemy, row, 5) && !isSquareAttacked(pos, enemy, row, 6)) {
    out.push({ x: 6, y: row, castle: 'K', rookFrom: [7, row], rookTo: [5, row] });
  }
  const rookQ = manAt(pos, row, 0);
  if (canQ && rookQ && rookQ.my === man.my && rookQ.type === 'rook' &&
    !manAt(pos, row, 1) && !manAt(pos, row, 2) && !manAt(pos, row, 3) &&
    !isSquareAttacked(pos, enemy, row, 3) && !isSquareAttacked(pos, enemy, row, 2)) {
    out.push({ x: 2, y: row, castle: 'Q', rookFrom: [0, row], rookTo: [3, row] });
  }
  return out;
}

// ---------- 局面执行 / 回滚 ----------

function gotoPiece(pos, man, yy, xx) {
  delete pos.map[man.y][man.x];
  const eat = pos.map[yy][xx];
  pos.map[yy][xx] = man.key;
  man.y = yy; man.x = xx;
  return eat;
}

export function execMove(pos, man, pace) {
  const info = {
    ox: man.x, oy: man.y, eat: null, eatMan: null,
    epMan: null, epKey: null, epX: -1, epY: -1,
    rook: null, rookFrom: null, rookTo: null,
  };
  if (pace.ep) {
    info.epX = pace.capX; info.epY = pace.capY;
    info.epKey = pos.map[info.epY][info.epX];
    if (info.epKey) {
      info.epMan = pos.mans[info.epKey];
      pos.map[info.epY][info.epX] = null;
      delete pos.mans[info.epKey];
    }
  }
  const eaten = gotoPiece(pos, man, pace.y, pace.x);
  info.eat = eaten;
  if (eaten) { info.eatMan = pos.mans[eaten]; delete pos.mans[eaten]; }
  if (pace.castle) {
    const rk = manAt(pos, pace.rookFrom[1], pace.rookFrom[0]);
    info.rook = rk || null;
    info.rookFrom = pace.rookFrom.slice();
    info.rookTo = pace.rookTo.slice();
    if (info.rook) gotoPiece(pos, info.rook, info.rookTo[1], info.rookTo[0]);
  }
  return info;
}

export function undoMove(pos, man, pace, info) {
  if (info.rook) gotoPiece(pos, info.rook, info.rookFrom[1], info.rookFrom[0]);
  gotoPiece(pos, man, info.oy, info.ox);
  pos.map[pace.y][pace.x] = info.eat;
  if (info.eat) pos.mans[info.eat] = info.eatMan;
  if (info.epMan) {
    pos.map[info.epY][info.epX] = info.epKey;
    pos.mans[info.epKey] = info.epMan;
  }
}

// 依据走子更新易位权，返回旧权利对象以便回滚
function applyRights(pos, man, info) {
  const oldRights = pos.rights;
  pos.rights = updateRights(pos.rights, man, info.ox, info.oy, info.eatMan || info.epMan);
  return oldRights;
}

// 兵双步后生成新的 ep 快照；其余走法清掉 ep
export function nextEp(man, fromY, toY) {
  if (man.type === 'pawn' && Math.abs(toY - fromY) === 2) {
    return { x: man.x, y: (fromY + toY) / 2, capX: man.x, capY: toY, side: man.my ? 1 : -1 };
  }
  return null;
}

// ---------- 评估 ----------

// 通路兵：相邻三列前方没有对方同列/邻列兵
function passedPawnBonus(man) {
  const dir = man.my ? -1 : 1;
  const startY = man.my ? 1 : 6; // 距底线的剩余行数越大，奖励越高
  const rankProgress = man.my ? (6 - man.y) : (man.y - 1);
  return 12 + rankProgress * 8;
}

export function evaluate(pos, my) {
  let val = 0;
  const pawnList = { white: [], black: [] };
  const pawnFile = { white: [0,0,0,0,0,0,0,0], black: [0,0,0,0,0,0,0,0] };
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const m = manAt(pos, y, x);
      if (!m) continue;
      const v = m.valueAt(y, x);
      val += m.my === my ? v : -v;
      if (m.type === 'pawn') {
        const side = m.my ? 'white' : 'black';
        pawnList[side].push(m);
        pawnFile[side][x]++;
      }
    }
  }

  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const m = manAt(pos, y, x);
      if (!m) continue;
      const sign = m.my === my ? 1 : -1;
      if (m.type === 'pawn') {
        const enemySide = m.my ? 'black' : 'white';
        let blocked = false;
        for (const p of pawnList[enemySide]) {
          if (Math.abs(p.x - m.x) <= 1 && (m.my ? p.y > m.y : p.y < m.y)) { blocked = true; break; }
        }
        if (!blocked) val += sign * passedPawnBonus(m);
      } else if (m.type === 'rook') {
        const pawnsOnFile = pawnFile.white[x] + pawnFile.black[x];
        if (pawnsOnFile === 0) val += sign * 22;        // 开放线
        else if (pawnFile[m.my ? 'white' : 'black'][x] === 0) val += sign * 10; // 半开放线
      } else if (m.type === 'king') {
        // 王中心化：越靠近棋盘中心奖励越高（终局更主动）
        const centerDist = Math.abs(x - 3.5) + Math.abs(y - 3.5);
        val += sign * Math.max(0, 6 - centerDist) * 3;
      }
    }
  }
  return val;
}

// ---------- 合法着法枚举（含送将过滤） ----------

export function legalMoves(pos, my) {
  const out = [];
  for (const key in pos.mans) {
    const man = pos.mans[key];
    if (man.my !== my) continue;
    let paces = plainPaces(pos, man);
    if (man.type === 'king') paces = paces.concat(castlePaces(pos, man));
    for (let i = 0; i < paces.length; i++) {
      const pace = paces[i];
      const info = execMove(pos, man, pace);
      const oldRights = applyRights(pos, man, info);
      if (!isKingInCheck(pos, my)) out.push({ man: man, pace: pace });
      pos.rights = oldRights;
      undoMove(pos, man, pace, info);
    }
  }
  return out;
}

// ---------- 置换表 ----------

function rightsStr(r) {
  const s = (r.whiteK ? 'K' : '') + (r.whiteQ ? 'Q' : '') + (r.blackK ? 'k' : '') + (r.blackQ ? 'q' : '');
  return s || '-';
}

function posKey(pos, my) {
  let s = my ? 'w' : 'b';
  s += rightsStr(pos.rights || defaultRights());
  s += pos.ep ? ('ep' + pos.ep.x + ',' + pos.ep.y) : '-';
  for (let y = 0; y < 8; y++) {
    s += '|' + pos.map[y].join(',');
  }
  return s;
}

const TT_LIMIT = 200000;
const NODE_LIMIT = 200000;   // 单次搜索节点护栏，超限直接回退到当前评估，避免深搜索爆炸
const QUIESCENCE_DEPTH = 8; // 静止搜索（只吃子）最大延伸层数

function moveRef(man, pace) { return { key: man.key, y: pace.y, x: pace.x }; }
function sameMove(ref, man, pace) {
  return ref && ref.key === man.key && ref.y === pace.y && ref.x === pace.x;
}

function makeCtx(opts) {
  return {
    nodes: 0,
    limit: (opts && opts.nodeLimit) || NODE_LIMIT,
    deadline: (opts && opts.timeMs) ? Date.now() + opts.timeMs : null,
    history: new Map(),   // 历史启发：越常带来剪枝的静态着法分越高
    killers: [],         // 每个 ply 最多记 2 个失败-高着法（杀手）
  };
}

function overBudget(ctx) {
  return ctx.nodes > ctx.limit || (ctx.deadline !== null && Date.now() > ctx.deadline);
}

// 跨回合复用的置换表（同模块内多次 searchBest 之间保留；局面键含全盘/权利/ep，命中安全）
let persistentTT = null;

/** 清空跨回合置换表（新开局 / 悔棋重开时调用） */
export function resetEngineCache() {
  persistentTT = null;
}

function scoreMove(pos, m, ttBest, ply, ctx) {
  const target = manAt(pos, m.pace.y, m.pace.x);
  let s;
  if (ttBest && sameMove(ttBest, m.man, m.pace)) s = 1000000000;
  else if (m.pace.promote) s = 8000000;
  else if (target) s = 10000000 + BASE_VALUE[target.type] * 10 - BASE_VALUE[m.man.type];
  else if ((ctx.killers[ply] || []).some(k => sameMove(k, m.man, m.pace))) s = 5000000;
  else s = ctx.history.get(moveRef(m.man, m.pace).key + ',' + m.pace.y + ',' + m.pace.x) || 0;
  return s;
}

function orderMoves(pos, moves, ttBest, ply, ctx) {
  const scored = moves.map(function (m) { return { m: m, s: scoreMove(pos, m, ttBest, ply, ctx) }; });
  scored.sort(function (a, b) { return b.s - a.s; });
  return scored;
}

// ---------- 静止搜索：叶子节点只展开吃子（被将军时展开全部），避免地平线漏算 ----------

function quiescence(pos, A, B, my, ply, qd, ctx) {
  if (overBudget(ctx)) return evaluate(pos, my);
  ctx.nodes++;

  const inCheck = isKingInCheck(pos, my);
  const stand = evaluate(pos, my);
  if (!inCheck) {
    if (stand >= B) return B;
    if (stand > A) A = stand;
  }

  const all = legalMoves(pos, my);
  if (all.length === 0) return inCheck ? -MATE + ply : stand;

  // 未被将军时只看吃子；被将军时必须给所有合法逃逸着法
  const qmoves = inCheck ? all : all.filter(function (m) {
    return !!m.pace.ep || !!manAt(pos, m.pace.y, m.pace.x);
  });
  const scored = orderMoves(pos, qmoves, null, ply, ctx);
  const oldEp = pos.ep;

  for (let i = 0; i < scored.length; i++) {
    const man = scored[i].m.man;
    const pace = scored[i].m.pace;
    const info = execMove(pos, man, pace);
    const oldRights = applyRights(pos, man, info);
    pos.ep = nextEp(man, info.oy, pace.y);
    let v;
    if (qd <= 0) v = evaluate(pos, !my);
    else v = -quiescence(pos, -B, -A, !my, ply + 1, qd - 1, ctx);
    pos.ep = oldEp;
    pos.rights = oldRights;
    undoMove(pos, man, pace, info);

    if (v >= B) return B;
    if (v > A) A = v;
  }
  return A;
}

// ---------- Alpha-Beta ----------

function alphabeta(pos, A, B, depth, my, tt, ply, ctx) {
  if (overBudget(ctx)) return evaluate(pos, my);
  ctx.nodes++;

  const key = posKey(pos, my);
  const entry = tt.get(key);
  if (entry && entry.depth >= depth) {
    if (entry.bound === 'exact') return entry.val;
    if (entry.bound === 'lower' && entry.val >= B) return entry.val;
    if (entry.bound === 'upper' && entry.val <= A) return entry.val;
  }

  const moves = legalMoves(pos, my);
  if (moves.length === 0) {
    return isKingInCheck(pos, my) ? -MATE + ply : 0;
  }

  const ttBest = entry && entry.best ? entry.best : null;
  const scored = orderMoves(pos, moves, ttBest, ply, ctx);

  let bestVal = -Infinity;
  let bestMove = null;
  const origA = A;
  const oldEp = pos.ep;
  for (let i = 0; i < scored.length; i++) {
    const man = scored[i].m.man;
    const pace = scored[i].m.pace;
    const info = execMove(pos, man, pace);
    const oldRights = applyRights(pos, man, info);
    pos.ep = nextEp(man, info.oy, pace.y);
    let v;
    if (depth <= 1) {
      v = -quiescence(pos, -B, -A, !my, ply + 1, QUIESCENCE_DEPTH, ctx);
    } else {
      v = -alphabeta(pos, -B, -A, depth - 1, !my, tt, ply + 1, ctx);
    }
    pos.ep = oldEp;
    pos.rights = oldRights;
    undoMove(pos, man, pace, info);

    if (v > bestVal) {
      bestVal = v;
      bestMove = moveRef(man, pace);
    }
    if (bestVal >= B) {
      // 非吃子的失败-高着法记为杀手，并累加历史分
      const isCapture = !!pace.ep || !!manAt(pos, pace.y, pace.x);
      if (!isCapture) {
        const hk = man.key + ',' + pace.y + ',' + pace.x;
        ctx.history.set(hk, (ctx.history.get(hk) || 0) + depth * depth);
        const killers = ctx.killers[ply] || [];
        killers.unshift(moveRef(man, pace));
        if (killers.length > 2) killers.pop();
        ctx.killers[ply] = killers;
      }
      break;
    }
    if (bestVal > A) A = bestVal;
  }

  let bound = 'upper';
  if (bestVal >= B) bound = 'lower';
  else if (bestVal > origA) bound = 'exact';
  if (tt.size < TT_LIMIT) {
    tt.set(key, { depth: depth, val: bestVal, bound: bound, best: bestMove });
  }
  return bestVal;
}

// ---------- 根节点：迭代加深 ----------

function rootSearch(pos, my, maxDepth, tt, ctx) {
  let result = null;
  for (let d = 1; d <= maxDepth; d++) {
    const moves = legalMoves(pos, my);
    if (moves.length === 0) break;
    const scored = orderMoves(pos, moves, null, 0, ctx);

    let bestVal = -Infinity, bestMove = null;
    const oldEp = pos.ep;
    for (let i = 0; i < scored.length; i++) {
      const man = scored[i].m.man;
      const pace = scored[i].m.pace;
      const info = execMove(pos, man, pace);
      const oldRights = applyRights(pos, man, info);
      pos.ep = nextEp(man, info.oy, pace.y);
      const v = -alphabeta(pos, -999999, 999999, d - 1, !my, tt, 1, ctx);
      pos.ep = oldEp;
      pos.rights = oldRights;
      undoMove(pos, man, pace, info);
      if (v > bestVal) {
        bestVal = v;
        bestMove = { key: man.key, y: pace.y, x: pace.x, val: bestVal,
          ep: !!pace.ep, capX: pace.capX != null ? pace.capX : null, capY: pace.capY != null ? pace.capY : null,
          castle: pace.castle || null,
          rookFrom: pace.rookFrom ? pace.rookFrom.slice() : null,
          rookTo: pace.rookTo ? pace.rookTo.slice() : null };
      }
      if (overBudget(ctx)) break;
    }
    if (bestMove) result = bestMove;
    // 预算护栏：节点超限或到达时限，不再继续加深
    if (overBudget(ctx)) break;
  }
  return result;
}

/**
 * 入口：给定平面 map、当前 ep、易位权 rights、执先方 my，返回最佳着法。
 * @returns {{key,y,x,val,ep,capX,capY,castle,rookFrom,rookTo}|null}
 */
export function searchBest(map, ep, rights, my, maxDepth, opts) {
  const pos = buildPosition(map, ep, rights);
  const reuse = !(opts && opts.reuseTT === false);
  const tt = reuse ? (persistentTT || (persistentTT = new Map())) : new Map();
  const ctx = makeCtx(opts);
  return rootSearch(pos, my, maxDepth, tt, ctx);
}
