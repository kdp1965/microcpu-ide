// SPDX-License-Identifier: Apache-2.0
// asm.js - the MicroCPU assembler, the same language as tools/microcpu.py in
// the chip's repository, with the line of every word kept for the editor.
// Browser (global MCAsm) or Node (module.exports).
//
// There are two MicroCPUs: the gf180mcu one (ttgf26e, variant "gf") has INCP
// and DECP, one word each, on the codes F8..FF, which in the sky130 one
// (ttsky26e, "sky") are jumps.  Everything else is the same.
(function (root, factory) {
  const m = factory();
  if (typeof module === "object" && module.exports) module.exports = m;
  else root.MCAsm = m;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const IMM = { LDI: 0, ADI: 1, ANI: 2, ORI: 3, XRI: 4, CPI: 5, IN: 14 };
  const REG = { ADD: [6, 0], ADC: [6, 1], SUB: [6, 2], SBC: [6, 3], AND: [7, 0], OR: [7, 1], XOR: [7, 2], CMP: [7, 3],
                LD: [8, 0], ST: [8, 1], INC: [8, 2], DEC: [8, 3] };
  const SHF = { SHR: 0, RRC: 1, SHL: 2, RLC: 3 };
  const BRA = { BR: 10, BZ: 11, BNZ: 12, BC: 13 };
  const JMP = { JMP: 0, JZ: 1, JNZ: 2, JC: 3, JNC: 4, CALL: 5, RET: 6, JPX: 7 };
  const PAIR = { INCP: 0xf8, DECP: 0xfc };          // + 2 for the pair {R3, R2}; variant "gf" only
  const OTHER = ["OUT", "STM", "STN", "LDM", "HALT", "NOP", "INCP", "DECP"];
  const MNEMONICS = [].concat(Object.keys(IMM), Object.keys(REG), Object.keys(SHF), Object.keys(BRA), Object.keys(JMP), OTHER);
  const NEEDS_ARG = new Set([].concat(Object.keys(IMM), Object.keys(REG), Object.keys(BRA), ["OUT", "JMP", "JZ", "JNZ", "JC", "JNC", "CALL"]));

  const hex3 = (v) => v.toString(16).toUpperCase().padStart(3, "0");

  function parseInt0(t) {
    const m = /^([+-]?)(0x[0-9a-f]+|0b[01]+|0o[0-7]+|\d+)$/i.exec(t);
    if (!m) return null;
    const s = m[2].toLowerCase();
    const v = s.startsWith("0b") ? parseInt(s.slice(2), 2) : s.startsWith("0o") ? parseInt(s.slice(2), 8) : Number(s);
    return m[1] === "-" ? -v : v;
  }

  // -> { rom: [12-bit words], errors: [{line, msg}], rows: [{line, addr, words}],
  //      lineAddr: [address of the first word of each line, or -1], addrLine: {address: line},
  //      labels: {name: address} }      lines count from 0
  function assemble(text, variant) {
    const gf = variant !== "sky";
    const src = text.split(/\r?\n/);
    const items = [];                 // { pc, s, line }
    const labels = {}, errors = [];
    let pc = 0;
    src.forEach((raw, line) => {
      let s = raw.split(";")[0].trim();
      for (;;) {
        const m = /^(\w+):\s*(.*)$/.exec(s);
        if (!m) break;
        if (m[1] in labels) errors.push({ line, msg: "label " + m[1] + " is defined twice" });
        labels[m[1]] = pc; s = m[2];
      }
      const eq = /^(\w+)\s*=\s*(\S+)$/.exec(s);          // NAME = number: a constant, used like a label
      if (eq) {
        const v = parseInt0(eq[2]);
        if (v === null) errors.push({ line, msg: "not a number: " + eq[2] });
        else if (eq[1] in labels) errors.push({ line, msg: eq[1] + " is defined twice" });
        else labels[eq[1]] = v;
        return;
      }
      if (s === ".page") {
        while (pc % 16) { items.push({ pc, s: "HALT", line }); pc++; }
        return;
      }
      if (s) {
        items.push({ pc, s, line });
        pc += s.split(/\s+/)[0].toUpperCase() in JMP ? 2 : 1;
      }
    });
    if (pc > 4096) errors.push({ line: src.length - 1, msg: "the program is " + pc + " words: the address space is 4096" });

    const rom = [], rows = [], lineAddr = new Array(src.length).fill(-1), addrLine = {};
    for (const it of items) {
      const p = it.s.replace(/,/g, " ").split(/\s+/).filter((x) => x);
      const mn = p[0].toUpperCase();
      const has = p.length > 1;
      const arg = has ? p[1] : "0";
      const fail = (msg) => { throw new Error(msg); };
      const num = (t) => {
        const m = /^(lo|mid|hi)\((\w+)\)$/.exec(t);
        if (m) {
          if (!(m[2] in labels)) fail("no label " + m[2]);
          return (labels[m[2]] >> { lo: 0, mid: 4, hi: 8 }[m[1]]) & 15;
        }
        if (t in labels) return labels[t];
        const v = parseInt0(t);
        if (v === null) fail(/^[A-Za-z_]\w*$/.test(t) ? "no label " + t : "not a number: " + t);
        return v;
      };
      const reg = (t) => {
        const m = /^R?([0-3])$/i.exec(t);
        if (!m) fail("a register R0..R3 is expected, not " + t);
        return Number(m[1]);
      };
      let words;
      try {
        if (NEEDS_ARG.has(mn) && !has) fail(mn + " needs an operand");
        if (p.length > 2) fail("too many operands");
        if (mn in IMM) {
          const v = num(arg);
          if (mn === "IN" && !(v >= 0 && v <= 14)) fail("IN port 0..14");
          if (mn !== "IN" && parseInt0(arg) !== null && !(v >= -8 && v <= 15)) fail("the operand is 4 bits: " + arg);
          words = [(IMM[mn] << 4) | (v & 15)];
        } else if (mn in REG) words = [(REG[mn][0] << 4) | (REG[mn][1] * 4 + reg(arg))];
        else if (mn in SHF) words = [0x90 | SHF[mn]];
        else if (mn === "OUT") {
          const v = num(arg);
          if (!(v >= 0 && v <= 9)) fail("OUT port 0..9");
          words = [0x94 + v];
        } else if (mn in PAIR) {
          if (!gf) fail(mn + " is not in the sky130 MicroCPU (ttsky26e)");
          const low = has ? reg(arg) : 0;
          if (low !== 0 && low !== 2) fail(mn + " R0 (the pair R1:R0) or R2 (the pair R3:R2)");
          words = [PAIR[mn] | low];
        } else if (mn === "STM") words = [0x9f];
        else if (mn === "STN") words = [0x9e];
        else if (mn === "LDM") words = [0xef];
        else if (mn in BRA) {
          let t;
          if (arg in labels) t = labels[arg];
          else {
            const v = parseInt0(arg);
            if (v === null) fail("no label " + arg);
            t = (it.pc & 0xff0) | v;
          }
          if (t >> 4 !== it.pc >> 4) fail("branch from 0x" + hex3(it.pc) + " to 0x" + hex3(t) + ", in another 16-word page: use JMP");
          words = [(BRA[mn] << 4) | (t & 15)];
        } else if (mn in JMP) words = [0xf0 | JMP[mn], num(arg) & 0xfff];
        else if (mn === "HALT") words = [0xa0 | (it.pc & 15)];
        else if (mn === "NOP") words = [0x30];
        else fail("unknown instruction " + p[0]);
      } catch (e) {
        errors.push({ line: it.line, msg: e.message });
        words = mn in JMP ? [0xa0 | (it.pc & 15), 0] : [0xa0 | (it.pc & 15)];
      }
      rows.push({ line: it.line, addr: it.pc, words });
      if (lineAddr[it.line] < 0) lineAddr[it.line] = it.pc;
      if (!(it.pc in addrLine)) addrLine[it.pc] = it.line;
      for (const w of words) rom.push(w);
    }
    return { rom, errors, rows, lineAddr, addrLine, labels };
  }

  // one instruction as text, for the status line (w2: the word after a jump)
  function disasm(w, w2, variant) {
    const op = (w >> 4) & 15, n = w & 15;
    const find = (o, v) => Object.keys(o).find((k) => o[k] === v);
    if (op <= 5) return find(IMM, op) + " " + n;
    if (op === 6 || op === 7 || op === 8) return Object.keys(REG).find((k) => REG[k][0] === op && REG[k][1] === n >> 2) + " R" + (n & 3);
    if (op === 9) return n < 4 ? find(SHF, n) : n === 15 ? "STM" : n === 14 ? "STN" : "OUT " + (n - 4);
    if (op <= 13) return find(BRA, op) + " " + n;
    if (op === 14) return n === 15 ? "LDM" : "IN " + n;
    if (n & 8 && variant !== "sky") return (n & 4 ? "DECP R" : "INCP R") + (n & 3);
    const j = find(JMP, n & 7);
    return j === "RET" || j === "JPX" ? j : j + " 0x" + hex3(w2 || 0);
  }

  return { assemble, disasm, MNEMONICS, hex3 };
});
