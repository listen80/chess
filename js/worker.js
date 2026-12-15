/**
 * 国际象棋 AI Worker（模块版）
 * 规则 / 估值 / 搜索全部来自共享引擎 engine.js，Worker 仅负责在后台线程跑搜索。
 * 入参：{ map, ep, rights, my, depth }；回传：{ key, y, x, val, ep, capX, capY, castle, rookFrom, rookTo }
 */
import { searchBest } from './engine.js';

self.onmessage = function (e) {
  const data = e.data || {};
  const best = searchBest(data.map, data.ep || null, data.rights || null, !!data.my, data.depth || 3, {
    timeMs: data.timeMs || null,
    nodeLimit: data.nodeLimit || null,
  });
  self.postMessage(best);
};
