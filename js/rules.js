/**
 * 国际象棋 纯规则层（不接触 DOM，可在 Node 直接单测）
 * 约定：
 * - map[y][x] 存棋子 key（空位为 falsy）；mans[key] 为棋子对象
 * - 棋子对象需提供：x、y、my（true 白 / false 黑）、type、key、pace()、goto(y,x)
 * - pace() 返回拟合法着法 [{x,y}]；goto 原地推进并返回被吃 key（可能为 falsy）
 * - 易位权 rights：{ whiteK, whiteQ, blackK, blackQ }，缺省视为全部拥有
 */

// 初始易位权：双方王翼 / 后翼均可易位
export function defaultRights() {
  return { whiteK: true, whiteQ: true, blackK: true, blackQ: true };
}

// 依据一步走子（含被吃子）推导新的易位权，返回拷贝；不改动入参
// 王移动：失去本侧两翼；车从老家格移动：失去对应翼；车在老家格被吃：失去对应翼
export function updateRights(rights, man, fromX, fromY, captured) {
  var r = defaultRights();
  if (rights) Object.assign(r, rights);
  var sideRow = man.my ? 7 : 0;
  var kKey = man.my ? 'whiteK' : 'blackK';
  var qKey = man.my ? 'whiteQ' : 'blackQ';
  if (man.type === 'king') {
    r[kKey] = false; r[qKey] = false;
  }
  if (man.type === 'rook' && fromY === sideRow) {
    if (fromX === 7) r[kKey] = false;
    if (fromX === 0) r[qKey] = false;
  }
  if (captured && captured.type === 'rook') {
    var cRow = captured.my ? 7 : 0;
    if (captured.y === cRow) {
      if (captured.x === 7) { if (captured.my) r.whiteK = false; else r.blackK = false; }
      if (captured.x === 0) { if (captured.my) r.whiteQ = false; else r.blackQ = false; }
    }
  }
  return r;
}

export function kingSquare(map, mans, sideMy) {
  for (var y = 0; y < 8; y++) {
    for (var x = 0; x < 8; x++) {
      var z = map[y][x];
      if (z && mans[z] && mans[z].my === sideMy && mans[z].type === 'king') {
        return { y: y, x: x };
      }
    }
  }
  return null;
}

// 格子 (y,x) 是否被 byMy 方任一子攻击（兵斜吃、马步、直线/斜线均取自拟合法着法表）
export function isSquareAttacked(map, mans, byMy, y, x) {
  for (var key in mans) {
    var m = mans[key];
    if (m.my !== byMy) continue;
    var paces = m.pace();
    for (var i = 0; i < paces.length; i++) {
      if (paces[i].y === y && paces[i].x === x) return true;
    }
  }
  return false;
}

export function isKingInCheck(map, mans, sideMy) {
  var k = kingSquare(map, mans, sideMy);
  if (!k) return false;
  return isSquareAttacked(map, mans, !sideMy, k.y, k.x);
}

// 模拟把 man 走到 (ty,tx)，返回是否使己方王仍处于被将军（送将着法）
// pace.ep 时被吃的过路兵不在目标格，而在 capX/capY，需一并移除并在回滚时复原
export function leavesKingInCheck(map, mans, man, ty, tx, pace) {
  var ox = man.x, oy = man.y;
  var epKey = null, epMan = null, epX = -1, epY = -1;
  if (pace && pace.ep) {
    epX = pace.capX; epY = pace.capY;
    epKey = map[epY][epX];
    if (epKey) { epMan = mans[epKey]; map[epY][epX] = null; }
  }
  var eat = man.goto(ty, tx);
  var unsafe = isKingInCheck(map, mans, man.my);
  man.goto(oy, ox);
  map[ty][tx] = eat;
  if (epMan) { map[epY][epX] = epKey; mans[epKey] = epMan; }
  return unsafe;
}

export function legalPaces(map, mans, man, rights) {
  var paces = man.pace().filter(function (p) {
    return !leavesKingInCheck(map, mans, man, p.y, p.x, p);
  });
  if (man.type === 'king') paces = paces.concat(castlePaces(map, mans, man, rights));
  return paces;
}

export function legalMoveCount(map, mans, sideMy) {
  var n = 0;
  for (var key in mans) {
    var m = mans[key];
    if (m.my === sideMy) n += legalPaces(map, mans, m).length;
  }
  return n;
}

// 王车易位：王与对应车仍在初始位、中间格空、王当前/途经/落点均不受攻击，且仍保有对应易位权。
// 返回标记 castle 的着法 { x,y,castle:'K'|'Q',rookFrom:[x,y],rookTo:[x,y] }
function castlePaces(map, mans, man, rights) {
  var out = [];
  if (man.type !== 'king') return out;
  rights = rights || defaultRights();
  var my = man.my;
  var row = my ? 7 : 0;
  if (man.y !== row || man.x !== 4) return out;
  if (isKingInCheck(map, mans, my)) return out; // 王被将军不能易位
  var enemy = !my;
  var canK = my ? rights.whiteK : rights.blackK;
  var canQ = my ? rights.whiteQ : rights.blackQ;

  // 王翼：车在 x=7，中间 x=5/6 空，王途经 x=5、落点 x=6 不受攻
  var rookK = map[row][7];
  if (canK && rookK && mans[rookK] && mans[rookK].my === my && mans[rookK].type === 'rook' &&
    !map[row][5] && !map[row][6] &&
    !isSquareAttacked(map, mans, enemy, row, 5) &&
    !isSquareAttacked(map, mans, enemy, row, 6)) {
    out.push({ x: 6, y: row, castle: 'K', rookFrom: [7, row], rookTo: [5, row] });
  }
  // 后翼：车在 x=0，中间 x=1/2/3 空，王途经 x=3、落点 x=2 不受攻
  var rookQ = map[row][0];
  if (canQ && rookQ && mans[rookQ] && mans[rookQ].my === my && mans[rookQ].type === 'rook' &&
    !map[row][1] && !map[row][2] && !map[row][3] &&
    !isSquareAttacked(map, mans, enemy, row, 3) &&
    !isSquareAttacked(map, mans, enemy, row, 2)) {
    out.push({ x: 2, y: row, castle: 'Q', rookFrom: [0, row], rookTo: [3, row] });
  }
  return out;
}
