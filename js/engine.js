/**
 * 国际象棋 纯逻辑引擎（不接触 DOM，主线程兜底与 Worker 共用同一份实现）
 * 包含：走法生成（含过路兵 ep / 王车易位）、攻击与将军判定、局面评估、
 *       Alpha-Beta 搜索、置换表（TT）、迭代加深（IID）。
 *
 * 坐标约定：map[y][x]，x∈[0,7] 列，y∈[0,7] 行；my=true 为白（y 向 0 推进）。
 * 棋子 key 形如 `white_rook` / `black_queen`。
 */
import values from './values.js';

export const BASE_VALUE = {
  pawn: 100, knight: 320, bishop: 330, rook: 500, queen: 900, king: 0,
};

const MATE = 100000;

function cloneMap(map) {
  return map.map(function (r) { return r.slice(); });
}

/** 由平面 map 与 ep 快照构造内部局面；mans 字典按 key 索引棋子对象 */
export function buildPosition(map, ep) {
  const pos = { map: cloneMap(map), mans: {}, ep: ep ? Object.assign({}, ep) : null };
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const key = pos.map[y][x];
      if (!key) continue;
      const info = key.split('_');
      const my = info[0] === 'white';
      const type = info[1];
      const man = {
        key: key, type: type, my: my, x: x, y: y,
        values: my ? values[type] : values[type].slice().reverse(),
      };
      man.valueAt = function (yy, xx) { return man.values[yy][xx]; };
      pos.mans[key] = man;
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
    // 直进
    const fy = y + dir;
    if (inB(fy, x) && !manAt(pos, fy, x)) {
      out.push({ x: x, y: fy });
      if (y === startRow && !manAt(pos, y + dir * 2, x)) {
        out.push({ x: x, y: y + dir * 2 });
      }
    }
    // 斜吃
    for (const sx of [-1, 1]) {
      const yy = y + dir, xx = x + sx;
      if (!inB(yy, xx)) continue;
      const m = manAt(pos, yy, xx);
      if (m && m.my !== my) out.push({ x: xx, y: yy });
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

// 王车易位：王与车仍在初始位、中间空、王当前/途经/落点不受攻
function castlePaces(pos, man) {
  const out = [];
  if (man.type !== 'king') return out;
  const row = man.my ? 7 : 0;
  if (man.y !== row || man.x !== 4) return out;
  if (isKingInCheck(pos, man.my)) return out;
  const enemy = !man.my;

  const rookK = manAt(pos, row, 7);
  if (rookK && rookK.my === man.my && rookK.type === 'rook' &&
    !manAt(pos, row, 5) && !manAt(pos, row, 6) &&
    !isSquareAttacked(pos, enemy, row, 5) && !isSquareAttacked(pos, enemy, row, 6)) {
    out.push({ x: 6, y: row, castle: 'K', rookFrom: [7, row], rookTo: [5, row] });
  }
  const rookQ = manAt(pos, row, 0);
  if (rookQ && rookQ.my === man.my && rookQ.type === 'rook' &&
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

// 兵双步后生成新的 ep 快照；其余走法清掉 ep
export function nextEp(man, fromY, toY) {
  if (man.type === 'pawn' && Math.abs(toY - fromY) === 2) {
    return { x: man.x, y: (fromY + toY) / 2, capX: man.x, capY: toY, side: man.my ? 1 : -1 };
  }
  return null;
}

// ---------- 评估 ----------

export function evaluate(pos, my) {
  let val = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const m = manAt(pos, y, x);
      if (!m) continue;
      const v = m.valueAt(y, x);
      val += m.my === my ? v : -v;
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
      if (!isKingInCheck(pos, my)) out.push({ man: man, pace: pace });
      undoMove(pos, man, pace, info);
    }
  }
  return out;
}

// ---------- 置换表 ----------

function posKey(pos, my) {
  let s = my ? 'w' : 'b';
  s += pos.ep ? ('ep' + pos.ep.x + ',' + pos.ep.y) : '-';
  for (let y = 0; y < 8; y++) {
    s += '|' + pos.map[y].join(',');
  }
  return s;
}

const TT_LIMIT = 200000;

// ---------- Alpha-Beta ----------

function alphabeta(pos, A, B, depth, my, tt, ply) {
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

  // 排序：TT 记的最佳着法优先，其余按 MVV-LVA
  const ttBest = entry && entry.best ? entry.best : null;
  const scored = moves.map(function (m) {
    let s = 0;
    const target = manAt(pos, m.pace.y, m.pace.x);
    if (target) s = BASE_VALUE[target.type] * 10 - BASE_VALUE[m.man.type];
    if (ttBest && ttBest.key === m.man.key && ttBest.y === m.pace.y && ttBest.x === m.pace.x) s += 100000;
    return { m: m, s: s };
  });
  scored.sort(function (a, b) { return b.s - a.s; });

  let bestVal = -Infinity;
  let bestMove = null;
  const origA = A;
  const oldEp = pos.ep;
  for (let i = 0; i < scored.length; i++) {
    const man = scored[i].m.man;
    const pace = scored[i].m.pace;
    const info = execMove(pos, man, pace);
    pos.ep = nextEp(man, info.oy, pace.y);
    let v;
    if (depth <= 1) {
      v = evaluate(pos, my);
    } else {
      v = -alphabeta(pos, -B, -A, depth - 1, !my, tt, ply + 1);
    }
    pos.ep = oldEp;
    undoMove(pos, man, pace, info);

    if (v > bestVal) {
      bestVal = v;
      bestMove = { key: man.key, y: pace.y, x: pace.x, ep: !!pace.ep,
        capX: pace.capX != null ? pace.capX : null, capY: pace.capY != null ? pace.capY : null,
        castle: pace.castle || null,
        rookFrom: pace.rookFrom ? pace.rookFrom.slice() : null, rookTo: pace.rookTo ? pace.rookTo.slice() : null };
    }
    if (bestVal >= B) break;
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

function rootSearch(pos, my, maxDepth, tt) {
  let result = null;
  for (let d = 1; d <= maxDepth; d++) {
    const moves = legalMoves(pos, my);
    if (moves.length === 0) break;
    const scored = moves.map(function (m) {
      let s = 0;
      const target = manAt(pos, m.pace.y, m.pace.x);
      if (target) s = BASE_VALUE[target.type] * 10 - BASE_VALUE[m.man.type];
      return { m: m, s: s };
    });
    scored.sort(function (a, b) { return b.s - a.s; });

    let bestVal = -Infinity, bestMove = null;
    const oldEp = pos.ep;
    for (let i = 0; i < scored.length; i++) {
      const man = scored[i].m.man;
      const pace = scored[i].m.pace;
      const info = execMove(pos, man, pace);
      pos.ep = nextEp(man, info.oy, pace.y);
      const v = -alphabeta(pos, -999999, 999999, d - 1, !my, tt, 1);
      pos.ep = oldEp;
      undoMove(pos, man, pace, info);
      if (v > bestVal) {
        bestVal = v;
        bestMove = { key: man.key, y: pace.y, x: pace.x, val: bestVal,
          ep: !!pace.ep, capX: pace.capX != null ? pace.capX : null, capY: pace.capY != null ? pace.capY : null,
          castle: pace.castle || null,
          rookFrom: pace.rookFrom ? pace.rookFrom.slice() : null,
          rookTo: pace.rookTo ? pace.rookTo.slice() : null };
      }
    }
    if (bestMove) result = bestMove;
  }
  return result;
}

/**
 * 入口：给定平面 map、当前 ep、执先方 my，返回最佳着法。
 * @returns {{key,y,x,val,ep,castle,rookFrom,rookTo}|null}
 */
export function searchBest(map, ep, my, maxDepth) {
  const pos = buildPosition(map, ep);
  const tt = new Map();
  return rootSearch(pos, my, maxDepth, tt);
}
