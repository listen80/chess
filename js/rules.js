/**
 * 国际象棋 纯规则层（不接触 DOM，可在 Node 直接单测）
 * 约定：
 * - map[y][x] 存棋子 key（空位为 falsy）；mans[key] 为棋子对象
 * - 棋子对象需提供：x、y、my（true 白 / false 黑）、type、key、pace()、goto(y,x)
 * - pace() 返回拟合法着法 [{x,y}]；goto 原地推进并返回被吃 key（可能为 falsy）
 */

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

export function legalPaces(map, mans, man) {
  return man.pace().filter(function (p) {
    return !leavesKingInCheck(map, mans, man, p.y, p.x, p);
  });
}

export function legalMoveCount(map, mans, sideMy) {
  var n = 0;
  for (var key in mans) {
    var m = mans[key];
    if (m.my === sideMy) n += legalPaces(map, mans, m).length;
  }
  return n;
}
