// SPDX-License-Identifier: Apache-2.0
// node test/test_model.js [CHIP_REPO] - asm.js and sim.js against tools/microcpu.py: the chip's test
// programs and this repository's examples assembled and run to their halt, and random ROMs run word by word.
"use strict";
const fs = require("fs"), path = require("path"), cp = require("child_process");
const { assemble } = require("../asm.js"), { Sim } = require("../sim.js");

const chip = process.argv[2] || path.join(__dirname, "../../../ttgf26e/ttgf26e-um-pettit-microcpu");     // its model knows both chips
const files = fs.readdirSync(path.join(chip, "test")).filter((f) => f.endsWith(".asm")).map((f) => path.join(chip, "test", f))
  .concat(fs.readdirSync(path.join(__dirname, "../examples")).filter((f) => f.endsWith(".asm") && !/keys|calc|counter/.test(f)).map((f) => path.join(__dirname, "../examples", f)));
let seed = 12345;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 4294967296) * n); };
const fuzz = [];
for (let i = 0; i < 40; i++) {
  const rom = [];
  for (let k = 0; k < 4096; k++) { let w = rnd(4096); if ((w & 0xff) === 0xf6) w ^= 1; if (rnd(3) === 0 && (w & 0xf0) >= 0xa0) w = rnd(0xa0); rom.push(w); }
  fuzz.push({ rom, inp: Array.from({ length: 15 }, () => rnd(16)), a: rnd(16), r: [rnd(16), rnd(16), rnd(16), rnd(16)], c: rnd(2), z: rnd(2),
              mem: Array.from({ length: 256 }, () => rnd(16)), words: 3000 });
}
for (const f of fuzz) f.variant = fuzz.indexOf(f) % 2 ? "sky" : "gf";
const req = { asm: files.map((f) => fs.readFileSync(f, "utf8")), fuzz };
const ans = JSON.parse(cp.execFileSync("python3", [path.join(__dirname, "ref.py"), chip], { input: JSON.stringify(req), maxBuffer: 1 << 28 }));

let checks = 0, bad = 0;
const same = (what, got, want) => {
  checks++;
  if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log("MISMATCH " + what + "\n  got  " + JSON.stringify(got).slice(0, 300) + "\n  want " + JSON.stringify(want).slice(0, 300)); }
};
(async () => {
  for (let i = 0; i < files.length; i++) {
    const name = path.basename(files[i]), want = ans.asm[i];
    const r = assemble(req.asm[i]);
    same(name + " errors", r.errors, []);
    // for the sky130 chip: the same words, or an error on every INCP / DECP line and none else
    const rs = assemble(req.asm[i], "sky"), pairs = req.asm[i].split(/\r?\n/).filter((l) => /^\s*(\w+:\s*)?(INCP|DECP)\b/i.test(l.split(";")[0])).length;
    same(name + " for sky130: errors", rs.errors.length, pairs);
    same(name + " for sky130: as the model", pairs ? "error" : rs.rom, want.sky);
    same(name + " rom", r.rom, want.rom);
    const sim = new Sim();
    await sim.load(r.rom);
    const st = await sim.run(5000000);
    same(name + " halts", st.reason, "halt");
    same(name + " words", st.total, want.words);
    same(name + " state", { pc: st.pc, a: st.a, r: st.r, c: st.c, z: st.z, mem: Array.from(st.mem), out: st.out },
         { pc: want.pc, a: want.a, r: want.r, c: want.c, z: want.z, mem: want.mem, out: want.out });
  }
  for (let i = 0; i < fuzz.length; i++) {
    const f = fuzz[i], want = ans.fuzz[i], sim = new Sim();
    sim.variant = f.variant;
    await sim.load(f.rom);
    sim.a = f.a; sim.r = f.r.slice(); sim.c = f.c; sim.z = f.z; sim.mem.set(f.mem); sim.inp.set(f.inp);
    for (let k = 0; k < f.words; k++) sim._word();
    const st = await sim.state();
    same("random ROM " + i + " (" + f.variant + ")", { pc: st.pc, a: st.a, r: st.r, c: st.c, z: st.z, mem: Array.from(st.mem), out: st.out }, want);
  }
  console.log(checks + " checks, " + bad + " failures");
  process.exit(bad ? 1 : 0);
})();
