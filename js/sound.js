/**
 * sound.js —— 终局提示音（无外部素材，WebAudio 振荡器合成）
 *
 * 与走子 / 吃子 / 将军的 ogg 素材互补：这里只覆盖胜 / 负 / 和三种终局音型。
 * 懒初始化：首次用户手势后才创建 AudioContext，避免浏览器自动播放限制报错；
 * 环境不支持时静默降级，不影响对局。
 */

let ctx = null;

function audioCtx() {
  try {
    if (!ctx && window.AudioContext) ctx = new window.AudioContext();
    if (ctx && ctx.state === "suspended") ctx.resume();
    return ctx;
  } catch (err) {
    return null;
  }
}

/**
 * 播放一声终局短音。
 * @param {"win"|"lose"|"draw"} kind 音型
 */
export function blip(kind = "draw") {
  const ac = audioCtx();
  if (!ac) return;

  const notes = {
    win: [523, 659, 784],
    lose: [300],
    draw: [392],
  }[kind] || [392];
  const dur = kind === "win" ? 0.14 : kind === "lose" ? 0.2 : 0.1;
  const type = kind === "lose" ? "square" : "sine";

  notes.forEach((freq, i) => {
    const t0 = ac.currentTime + i * 0.11;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (kind === "lose") {
      osc.frequency.exponentialRampToValueAtTime(140, t0 + dur);
    }
    gain.gain.setValueAtTime(0.08, t0);
    gain.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(t0);
    osc.stop(t0 + dur);
  });
}
