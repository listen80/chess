
import { init_map } from "./map.js";
import { Man } from "./Man.js";

function getValue(my) {
  var val = 0;
  var map = globalThis.map;
  for (var y = 0; y < 8; y++) {
    for (var x = 0; x < 8; x++) {
      var z = map[y][x];
      if (z) {
        var man = mans[z];
        var v = man.valueAt(y, x);
        if (man.my === my) {
          val += v;
        } else {
          val -= v;
        }
      }
    }
  }
  return val;
}

function getMans(my) {
  var mymans = [];
  var map = globalThis.map;
  for (var y = 0; y < 8; y++) {
    for (var x = 0; x < 8; x++) {
      var z = map[y][x];
      if (z) {
        var man = mans[z];
        if (man.my === my) {
          mymans.push(man);
        }
      }
    }
  }
  return mymans;
}

function getAlphaBeta(A, B, depth, map, my) {
  var val;
  var bestpace;

  var mymans = getMans(my);
  for (var i in mymans) {
    var man = mymans[i];
    var paces = man.pace();
    for (var t in paces) {
      var pace = paces[t];
      var x = man.x;
      var y = man.y;
      var eat = man.goto(pace.y, pace.x);
      if (depth > 1) {
        var best = getAlphaBeta(-B, -A, depth - 1, map, !my);
        if (best) {
          val = -best.val;
        } else {
          val = 9999;
        }
      } else {
        val = getValue(my);
      }

      man.goto(y, x);
      map[pace.y][pace.x] = eat;

      if (val >= B) {
        return {
          key: man.key,
          x: pace.y,
          y: pace.x,
          value: B,
        };
      }
      if (val > A) {
        A = val;
        bestpace = {
          key: man.key,
          y: pace.y,
          x: pace.x,
          val: val,
        };
      }
    }
  }
  return bestpace;
}

function clone2Arr(arr) {
  var a = [];
  for (var x in arr) {
    a.push(arr[x].slice());
  }
  return a;
}

function loadAudio(fn) {
  var arr = ["fail", "check", "eat", "move"];
  var done = false;
  function finish() {
    if (done) return;
    done = true;
    fn && fn();
  }
  arr.forEach(function (key) {
    var t = document.createElement("audio");
    t.preload = "auto";
    var settled = false;
    var settle = function () {
      if (settled) return;
      settled = true;
      audio[key] = function () {
        t.play().catch(function () {});
      };
      finish();
    };
    t.addEventListener("canplaythrough", settle);
    t.addEventListener("error", settle);
    t.src = "audio/" + key + ".ogg";
  });
  setTimeout(finish, 1200);
}

function loadImage(fn) {
  var imgsList = [
    "black_rook",
    "black_knight",
    "black_bishop",
    "black_queen",
    "black_king",
    "black_pawn",
    "white_pawn",
    "white_rook",
    "white_knight",
    "white_bishop",
    "white_queen",
    "white_king",
  ];
  var pending = imgsList.length;
  var done = false;
  function finish() {
    if (done) return;
    done = true;
    fn && fn();
  }
  function one() {
    pending--;
    if (pending <= 0) finish();
  }
  imgsList.forEach(function (key) {
    var img = document.createElement("img");
    imgs[key] = img;
    img.onload = one;
    img.onerror = one;
    img.src = "images/" + key + "_3.png";
  });
  setTimeout(finish, 1500);
}

function select(man) {
  if (preman) {
    preman.uncheck();
  }
  preman = man;
  man.check();
}

function unselect() {
  if (preman) {
    preman.uncheck();
  }
  preman = null;
}

function aftergo(key) {
  myturn = !myturn;
  unselect();
  if (key) {
    audio.eat();
  } else {
    audio.move();
  }
}

function move(man, y, x) {
  var eat = man.goto(y, x);
  aftergo(eat);
  draw();
  if (!pvp) {
    setTimeout(AIplay, 20);
  }
}

function initChess() {
  document.body.appendChild(canvas);
  canvas.onclick = function (event) {
    var x = (event.offsetX / 100) | 0;
    var y = (event.offsetY / 100) | 0;
    if (y < 0 || y > 7 || x < 0 || x > 7) return;
    if (myturn !== true && !pvp) return;

    var z = globalThis.map[y][x];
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
        audio.fail();
      }
      draw();
    } else if (clicked && clicked.my === myturn) {
      select(clicked);
      draw();
    }
  };

  for (var y = 0; y < 8; y++) {
    for (var x = 0; x < 8; x++) {
      var key = init_map[y][x];
      if (key) {
        var info = key.split("_");
        var man = new Man({
          x,
          y,
          my: info[0] === "white",
          type: info[1],
          img: imgs[info[0] + "_" + info[1]],
          key: key,
        });
        mans[key] = man;
      }
    }
  }
  start();
  // 兜底：图片解码可能晚于首帧绘制，任一图片就绪后补绘，并延迟再绘一帧，避免棋子丢失
  Object.keys(imgs).forEach(function (k) {
    var img = imgs[k];
    if (!img.complete) img.addEventListener("load", draw);
  });
  setTimeout(draw, 300);
}

function draw() {
  ctx.clearRect(0, 0, 800, 800);
  for (var y = 0; y < 8; y++) {
    for (var x = 0; x < 8; x++) {
      ctx.fillStyle = (y ^ x) % 2 ? "#222" : "#fff";
      ctx.fillRect(x * 100, y * 100, 100, 100);
      var z = globalThis.map[y][x];
      if (z) {
        var man = mans[z];
        if (man.checked) {
          ctx.beginPath();
          ctx.lineWidth = 4;
          ctx.strokeStyle = "lime";
          ctx.arc(x * 100 + 50, y * 100 + 50, 40, 0, Math.PI * 2);
          ctx.closePath();
          ctx.stroke();
        }
        ctx.drawImage(man.img, x * 100 + 18, y * 100 + 18, 64, 64);
      }
    }
  }
  if (preman) {
    for (var i = 0; i < preman.paces.length; i++) {
      var p = preman.paces[i];
      ctx.beginPath();
      ctx.lineWidth = 4;
      ctx.fillStyle = "lime";
      ctx.arc(p.x * 100 + 50, p.y * 100 + 50, 8, 0, Math.PI * 2);
      ctx.closePath();
      ctx.stroke();
    }
  }
}

function start(isPvp) {
  pvp = isPvp;
  globalThis.map = clone2Arr(init_map);
  unselect();
  draw();
}

const AI = (function () {
  if (location.protocol === "file:") {
    return function (data, callback) {
      callback &&
        callback(getAlphaBeta(-9999, 9999, data.depth, data.map, data.my));
    };
  } else {
    var worker = new Worker("js/worker.js");
    return function (data, callback) {
      worker.onmessage = function (event) {
        callback && callback(event.data);
      };
      worker.postMessage(data);
    };
  }
})();

function AIplay() {
  AI({ map: globalThis.map, depth: 3, my: false }, function (bestpace) {
    if (!bestpace || !mans[bestpace.key]) {
      draw();
      return;
    }
    var eat = mans[bestpace.key].goto(bestpace.y, bestpace.x);
    aftergo(eat);
    draw();
  });
}

var w = 800;
var h = 800;
var canvas = document.createElement("canvas");
var ctx = canvas.getContext("2d");
canvas.height = h;
canvas.width = w;
var audio = {};
var imgs = {};
var mans = {};
var preman = null;
var myturn = true;
var pvp = false;

globalThis.mans = mans;
globalThis.__debug = {
  get mans() { return mans; },
  get map() { return globalThis.map; },
  get preman() { return preman; },
  get myturn() { return myturn; },
  get pvp() { return pvp; },
  select: select,
  unselect: unselect,
};

function init() {
  loadAudio(function () {
    loadImage(function () {
      initChess();
    });
  });
}

init();
