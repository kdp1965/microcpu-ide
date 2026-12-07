// SPDX-License-Identifier: Apache-2.0
// sim.js - MicroCPU and its host in JavaScript: the same model as
// tools/microcpu.py, behind the interface the board has (board.js), so the IDE
// runs a program with or without a board.  Browser (global MCSim) or Node.
// sim.variant: "gf" (the gf180mcu MicroCPU, with INCP and DECP; the default)
// or "sky" (the sky130 one, where the codes F8..FF are jumps).
//
// A target:
//   load(rom)            the program (12-bit words); resets
//   reset()              the chip's reset: PC only.  The registers and flags stay.  The host's
//                        output ports, return addresses and waiting keys are cleared
//   run(n, skipFirst)    up to n instructions -> state.  It stops early at a halt
//                        (a branch to itself) or before a breakpoint (not one on
//                        the first instruction if skipFirst)
//   state()
//   setBreakpoints([addresses])
//   poke(addr, nibble), clearMem()
//   setInput(port, nibble)
//   key(cls, value)      a key for the keypad: ports 0 and 1 (see README)
//
// state: { pc, a, c, z, r: [R0..R3], sp, stack: [...], out: [10], inp: [15],
//          mem: Uint8Array(256), reason: "limit" | "halt" | "break", total, keys }
(function (root, factory) {
  const m = factory();
  if (typeof module === "object" && module.exports) module.exports = m;
  else root.MCSim = m;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  class Sim {
    constructor() {
      this.rom = [];
      this.mem = new Uint8Array(256);
      this.out = new Uint8Array(10);
      this.inp = new Uint8Array(15);
      this.bp = new Uint8Array(4096);
      this.stack = new Uint16Array(64);
      this.keys = [];
      this.a = 0; this.r = [0, 0, 0, 0]; this.c = 0; this.z = 0;
      this.name = "Simulator";
      this.variant = "gf";
      this._reset();
    }

    // the chip's reset clears only the PC; the host's side of a reset: the output ports, the
    // return addresses and the keys that were waiting
    _reset() {
      this.pc = 0; this.pend = 0; this.jt = 0; this.sp = 0; this.last = 0; this.total = 0; this.reason = "limit";
      this.out.fill(0); this.keys = []; this.inp[0] = 0; this.inp[1] = 0;
    }

    async load(rom) { this.rom = rom.slice(); this._reset(); return this.state(); }
    async reset() { this._reset(); return this.state(); }
    async setBreakpoints(list) { this.bp.fill(0); for (const a of list) this.bp[a & 0xfff] = 1; }
    async poke(addr, v) { this.mem[addr & 255] = v & 15; }
    async clearMem() { this.mem.fill(0); }
    async setInput(port, v) { this.inp[port] = v & 15; }
    async key(cls, v) { this.keys.push([cls & 15, v & 15]); this._nextKey(); }
    async close() {}

    _nextKey() {
      if (this.inp[0] === 0 && this.keys.length) { const k = this.keys.shift(); this.inp[1] = k[1]; this.inp[0] = k[0]; }
    }

    // one word: the chip (Model.step) with what the host does around it
    _word() {
      const pc = this.pc;
      let w = pc < this.rom.length ? this.rom[pc] : 0xa0 | (pc & 15);
      const nxt = (pc + 1) & 0xfff;
      if (this.pend) {
        if (this.last === 0xf6) { this.sp = (this.sp - 1) & 63; w = this.stack[this.sp]; }
        else if (this.last === 0xf7) w = (this.a << 8) | (this.r[1] << 4) | this.r[0];
        this.pc = this.jt ? w & 0xfff : nxt;
        this.pend = 0;
        return false;
      }
      w &= 0xff;
      const op = w >> 4, n = w & 15, k = n & 3, f = n >> 2;
      let inPort = -1;
      let imm = n;
      if (op === 14) {
        if (n === 15) imm = this.mem[(this.r[1] << 4) | this.r[0]];
        else { imm = this.inp[n]; inPort = n; }
      } else if (w === 0xf5) { this.stack[this.sp] = (pc + 2) & 0xfff; this.sp = (this.sp + 1) & 63; }
      this.last = w;

      const a = this.a, rv = this.r[k], c = this.c;
      let res = null, cn = null, np = nxt;
      const add = (x, y, ci) => { const s = x + y + ci; res = s & 15; cn = s >> 4; };
      if (op === 0 || op === 14) res = imm;
      else if (op === 1) add(a, n, 0);
      else if (op === 2) res = a & n;
      else if (op === 3) res = a | n;
      else if (op === 4) res = a ^ n;
      else if (op === 5) add(a, n ^ 15, 1);
      else if (op === 6) add(a, f < 2 ? rv : rv ^ 15, [0, c, 1, c][f]);
      else if (op === 7) {
        if (f === 3) add(a, rv ^ 15, 1);
        else res = [a & rv, a | rv, a ^ rv][f];
      } else if (op === 8) {
        if (f === 0) res = rv;
        else if (f === 1) this.r[k] = a;
        else { res = (rv + (f === 2 ? 1 : 15)) & 15; this.r[k] = res; }
      } else if (op === 9) {
        if (n >= 4) { /* the host's, below */ }
        else if (n & 2) add(a, a, n & 1 ? c : 0);
        else { res = (a >> 1) | (n & 1 ? c << 3 : 0); cn = a & 1; }
      } else {
        const cond = (i) => [1, this.z, 1 - this.z, this.c, 1 - this.c, 1, 1, 1][i];
        if (op === 15 && n & 8 && this.variant !== "sky") {
          // INCP, DECP (n = 1drr, rr the pair's low register): the pair as one 8-bit number
          const step = n & 4 ? 15 : 1, h = n & 2 ? 3 : 1;
          const hi = (this.r[h] + (this.r[h - 1] === (n & 4 ? 0 : 15) ? step : 0)) & 15;
          const low = (rv + step) & 15;
          if (!(k & 1)) this.r[h] = hi;
          this.r[k] = low;                     // (an odd rr, not for programs: only that register steps)
          this.z = low === 0 && hi === 0 ? 1 : 0;
        } else if (op === 15) { this.jt = cond(n & 7); this.pend = 1; }
        else if (cond(op - 10)) np = (pc & 0xff0) | n;
      }
      if (res !== null) {
        this.z = res === 0 ? 1 : 0;
        if (!(op === 5 || (op === 7 && f === 3) || (op === 8 && f >= 2))) this.a = res;
      }
      if (cn !== null) this.c = cn;
      this.pc = np;

      if (op === 9 && n >= 4) {
        if (n === 15) this.mem[(this.r[1] << 4) | this.r[0]] = this.a;
        else if (n === 14) this.mem[(this.r[3] << 4) | this.r[2]] = this.a;
        else this.out[n - 4] = this.a;
      }
      if (inPort === 1 && this.inp[0]) { this.inp[0] = 0; this._nextKey(); }
      return np === pc;                        // a branch to itself: halted
    }

    // skipFirst: do not stop at a breakpoint on the first instruction (the user said go from there)
    async run(n, skipFirst) {
      let count = 0, skip = !!skipFirst;
      this.reason = "limit";
      for (;;) {
        if (!this.pend) {
          if (count >= n) break;
          if (this.bp[this.pc] && !skip) { this.reason = "break"; break; }
          count++;
        }
        skip = false;
        this.total++;
        if (this._word()) { this.reason = "halt"; break; }
      }
      return this.state();
    }

    async state() {
      return { pc: this.pc, a: this.a, c: this.c, z: this.z, r: this.r.slice(), sp: this.sp,
               stack: Array.from(this.stack.slice(0, this.sp)), out: Array.from(this.out), inp: Array.from(this.inp),
               mem: this.mem.slice(), reason: this.reason, total: this.total, keys: this.keys.length };
    }
  }

  return { Sim };
});
