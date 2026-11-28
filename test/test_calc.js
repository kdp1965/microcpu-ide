// SPDX-License-Identifier: Apache-2.0
// node test/test_calc.js [KEYS] - examples/calc.asm in the simulator against a model of the calculator
// written here: fixed cases, then random key sequences, the ten output ports compared after every key.
"use strict";
const fs = require("fs"), path = require("path");
const { assemble } = require("../asm.js"), { Sim } = require("../sim.js");

const P8 = 100000000n, P7 = 10000000n;
class Model {
  constructor() { this.clear(); }
  clear() { this.e = { m: 0n, e: 0, s: 0 }; this.a = { m: 0n, e: 0, s: 0 }; this.op = 0; this.neu = 1; this.dp = 0; this.err = 0; }
  fresh() { this.e = { m: 0n, e: 0, s: 0 }; this.dp = 0; this.neu = 0; }
  key(c, v) {
    if (this.err) { this.clear(); return; }
    if (c === 1) {
      if (this.neu) this.fresh();
      const x = this.e;
      if (x.m >= P7) return;
      if (this.dp) { if (x.e === 7) return; x.e++; }
      x.m = x.m * 10n + BigInt(v);
    } else if (c === 2) {
      if (this.op && this.neu !== 1) { this.compute(); if (this.err) return; }
      this.a = Object.assign({}, this.e); this.op = v; this.neu = 1;
    } else if (v === 1) {
      if (!this.op) return;
      this.compute(); if (this.err) return;
      this.op = 0; this.neu = 1;
    } else if (v === 2) this.clear();
    else if (v === 3) { if (this.neu) this.fresh(); this.dp = 1; }
    else if (v === 4) { if (this.e.m !== 0n) this.e.s ^= 1; }
    else {
      if (this.e.s) { this.err = 1; return; }
      const n = this.e.m * 10n ** BigInt(8 - (this.e.e & 1));
      const isqrt = (x) => { let r = 0n; for (let b = 1n << 40n; b; b >>= 1n) if ((r + b) * (r + b) <= x) r += b; return r; };
      let x = n, w = isqrt(x), e = (this.e.e >> 1) + 4;
      while (w < P7 && e < 7) { x *= 100n; w = isqrt(x); e++; }
      this.finish(w, e, 0);
      if (!this.err) this.neu = 2;
    }
  }
  compute() {
    const a = Object.assign({}, this.a), b = this.e;
    let w, e, s;
    if (this.op <= 2) {
      const sb = b.s ^ (this.op === 2 ? 1 : 0);
      while (a.e !== b.e) {
        if (b.e > a.e) { if (a.m < P7) { a.m *= 10n; a.e++; } else { b.m /= 10n; b.e--; } }
        else if (b.m < P7) { b.m *= 10n; b.e++; } else { a.m /= 10n; a.e--; }
      }
      e = a.e; s = a.s;
      if (a.s === sb) w = a.m + b.m; else { w = a.m - b.m; if (w < 0n) { w = -w; s ^= 1; } }
    } else if (this.op === 3) { w = a.m * b.m; e = a.e + b.e; s = a.s ^ b.s; }
    else {
      if (b.m === 0n) { this.err = 1; return; }
      const n = a.m * 10n ** BigInt(b.e);
      w = n / b.m; let rem = n % b.m; e = a.e; s = a.s ^ b.s;
      while (w < P7 && e < 7) { rem *= 10n; w = w * 10n + rem / b.m; rem %= b.m; e++; }
    }
    this.finish(w, e, s);
  }
  finish(w, e, s) {
    while (w >= P8 || e > 7) { if (e === 0) { this.err = 1; return; } w /= 10n; e--; }
    while (e > 0 && w % 10n === 0n) { w /= 10n; e--; }
    if (w === 0n) s = 0;
    this.e = { m: w, e, s };
  }
  out() {
    if (this.err) return [12, 13, 12, 12, 11, 15, 15, 15, 15, 2];
    const d = [];
    let m = this.e.m;
    for (let i = 0; i < 8; i++) { d.push(Number(m % 10n)); m /= 10n; }
    for (let i = 7; i > this.e.e && d[i] === 0; i--) d[i] = 15;
    return d.concat([this.e.e, this.e.s]);
  }
}

const NAMES = { "1,": "", "2,1": "+", "2,2": "-", "2,3": "x", "2,4": "/", "3,1": "=", "3,2": "C", "3,3": ".", "3,4": "~", "3,5": "r" };
const name = (k) => (k[0] === 1 ? String(k[1]) : NAMES[k.join(",")]);
const parse = (s) => s.split("").map((ch) => (/\d/.test(ch) ? [1, Number(ch)] : { "+": [2, 1], "-": [2, 2], "x": [2, 3], "/": [2, 4], "=": [3, 1], "C": [3, 2], ".": [3, 3], "~": [3, 4], "r": [3, 5] }[ch]));
const text = (o) => {
  if (o[9] & 2) return "Error";
  let t = "";
  for (let i = 7; i >= 0; i--) t += (o[i] === 15 ? "" : "0123456789-EroL"[o[i]]) + (o[8] === i && i ? "." : "");
  return (o[9] & 1 ? "-" : "") + t;
};

(async () => {
  const r = assemble(fs.readFileSync(path.join(__dirname, "../examples/calc.asm"), "utf8"));
  if (r.errors.length) { console.log(r.errors); process.exit(1); }
  console.log("calc.asm: " + r.rom.length + " words");
  let checks = 0, bad = 0, worst = 0;
  const runKeys = async (keys, show) => {
    const sim = new Sim(), model = new Model();
    await sim.load(r.rom);
    let st = await sim.run(100000);
    let seq = "";
    for (const k of keys) {
      seq += name(k);
      await sim.key(k[0], k[1]); model.key(k[0], k[1]);
      const before = st.total;
      for (let i = 0; i < 400; i++) {                     // until it waits for a key again
        st = await sim.run(5000);
        if (st.pc <= r.labels.wait + 2 && st.pc >= r.labels.wait && st.inp[0] === 0) break;
      }
      worst = Math.max(worst, st.total - before);
      checks++;
      if (JSON.stringify(st.out) !== JSON.stringify(model.out())) {
        bad++;
        if (bad <= 10) console.log("MISMATCH after " + seq + "\n  got  " + text(st.out) + "  " + st.out + "\n  want " + text(model.out()) + "  " + model.out());
        return null;
      }
    }
    if (show) console.log("  " + seq.padEnd(28) + text(st.out));
    return st;
  };
  for (const c of ["12+34=", "2+3x4=", "1.5x4=", "10/4=", "1/3=", "2/3x3=", "5-8=", "5~x3=", "99999999+1=", "12345678x10=", "1/0=", "1/0=7+1=",
                   "0.1+0.2=", "100-0.01=", "12345678x0.5=", "1.2345678x1.2345678=", "22/7=", "8/0.125=", "0.0000001x0.1=", "5+=", "7x=", "9-9=", "3~-3~=", "1000000/0.0000001=", "2r", "16r", "0.25r", "9+16r=", "9+16r+1=", "2rx=", "99999999r", "0.0000001r", "5~r", "2r3", "144r/3="]) {
    await runKeys(parse(c), true);
  }
  let seed = 987654321;
  const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 4294967296) * n); };
  const total = Number(process.argv[2] || 20000);
  let keys = 0;
  while (keys < total) {
    const seq = [], n = 5 + rnd(40);
    for (let i = 0; i < n; i++) {
      const x = rnd(100);
      seq.push(x < 62 ? [1, rnd(10)] : x < 82 ? [2, 1 + rnd(4)] : x < 88 ? [3, 1] : x < 92 ? [3, 3] : x < 95 ? [3, 4] : x < 98 ? [3, 5] : [3, 2]);
    }
    keys += n;
    await runKeys(seq, false);
  }
  console.log(checks + " checks, " + bad + " failures; the slowest key took " + worst + " words");
  process.exit(bad ? 1 : 0);
})();
