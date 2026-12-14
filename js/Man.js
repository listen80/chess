import values from "./values.js";
import { bylaw } from "./bylaw.js";

export function Man({ y, x, my, type, img, key }) {
  this.x = x;
  this.y = y;
  this.my = my;
  this.type = type;
  this.img = img;
  this.key = key;
  this.checked = false;
  this.paces = [];
  this.values = this.my ? values[type] : values[type].slice().reverse();

  this.valueAt = function (yy, xx) {
    return this.values[yy][xx];
  };

  this.pace = function () {
    return bylaw[this.type](globalThis.map, this.y, this.x, this.my);
  };

  this.goto = function (yy, xx) {
    delete globalThis.map[this.y][this.x];
    var eat = globalThis.map[yy][xx];
    globalThis.map[yy][xx] = this.key;
    this.checked = false;
    this.paces = [];
    this.y = yy;
    this.x = xx;
    return eat;
  };

  this.check = function () {
    this.paces = this.pace();
    this.checked = true;
  };

  this.uncheck = function () {
    this.checked = false;
    this.paces = [];
  };

  this.ablego = function (yy, xx) {
    for (var i = 0; i < this.paces.length; i++) {
      var p = this.paces[i];
      if (p.y === yy && p.x === xx) {
        return true;
      }
    }
    return false;
  };
}
