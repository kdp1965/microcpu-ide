// SPDX-License-Identifier: Apache-2.0
// node test/test_board.js PORT [CHIP_REPO] - board.js against a real board (through test/bridge.py, which needs pyserial:
// PYSERIAL_PYTHON names a Python that has it):
// connect (uploading the bitstream if the board lacks it), then the same programs as test_model.js run on
// the board and in sim.js, compared; breakpoints, single steps, memory pokes and keys.
"use strict";
const fs = require("fs"), path = require("path"), cp = require("child_process");
const { assemble } = require("../asm.js"), { Sim } = require("../sim.js"), { Board, crc32 } = require("../board.js");
const BS = require("../bitstream.js");

const chip = process.argv[3] || path.join(__dirname, "../../../ttgf26e/ttgf26e-um-pettit-microcpu");     // its tests include INCP and DECP
const files = fs.readdirSync(path.join(chip, "test")).filter((f) => f.endsWith(".asm") && f !== "count.asm").map((f) => path.join(chip, "test", f))
  .concat(fs.readdirSync(path.join(__dirname, "../examples")).filter((f) => f.endsWith(".asm")).map((f) => path.join(__dirname, "../examples", f)));
let checks = 0, bad = 0;
const pick = (s) => ({ pc: s.pc, a: s.a, c: s.c, z: s.z, r: s.r, sp: s.sp, stack: s.stack, out: s.out, inp: s.inp, mem: Array.from(s.mem), reason: s.reason, total: s.total, keys: s.keys });
const same = (what, got, want) => {
  checks++;
  if (JSON.stringify(got) !== JSON.stringify(want)) { bad++; console.log("MISMATCH " + what + "\n  got  " + JSON.stringify(got).slice(0, 400) + "\n  want " + JSON.stringify(want).slice(0, 400)); }
};

(async () => {
  // the serial port through test/bridge.py (pyserial): stdin to the board, the board to stdout
  const br = cp.spawn(process.env.PYSERIAL_PYTHON || "python3", [path.join(__dirname, "bridge.py"), process.argv[2]], { stdio: ["pipe", "pipe", "inherit"] });
  const board = new Board({ write: (b) => new Promise((res, rej) => br.stdin.write(Buffer.from(b), (e) => (e ? rej(e) : res()))) }, (m) => console.log("  " + m));
  br.stdout.on("data", (d) => board.feed(new Uint8Array(d)));
  br.on("exit", (c) => { if (c) { console.log("bridge.py stopped (" + c + ")"); process.exit(1); } });
  const bytes = Uint8Array.from(Buffer.from(BS.b64, "base64"));
  const t0 = Date.now();
  const info = await board.connect({ bitstream: { bytes, crc: crc32(bytes) }, confirm: async (t) => { console.log("  (yes) " + t); return true; } });
  console.log("connected in " + (Date.now() - t0) + " ms:", JSON.stringify(info));

  // the simulator starts from the registers the chip has now: its reset does not clear them
  const prime = (sim, s) => { sim.a = s.a; sim.c = s.c; sim.z = s.z; sim.r = s.r.slice(); };
  for (const f of files) {
    const name = path.basename(f), r = assemble(fs.readFileSync(f, "utf8"));
    same(name + " assembles", r.errors, []);
    const sim = new Sim();
    await board.clearMem();
    let b = await board.load(r.rom), s = await sim.load(r.rom);
    prime(sim, b);
    same(name + " after load", pick(b), pick(await sim.state()));
    // twenty single steps, then chunks until both halt (or 300,000 instructions)
    for (let i = 0; i < 20; i++) { b = await board.run(1, true); s = await sim.run(1, true); same(name + " step " + i, pick(b), pick(s)); }
    const t = Date.now(); let n = 0;
    for (let i = 0; i < 30 && b.reason !== "halt"; i++) { b = await board.run(10000); s = await sim.run(10000); n += 10000; same(name + " chunk " + i, pick(b), pick(s)); }
    console.log(name + ": " + b.reason + " at " + b.pc.toString(16) + " after " + b.total + " words, " + Math.round(b.total / ((Date.now() - t) / 1000)) + " words/s");
  }

  // breakpoints: stop before every address of a small loop in turn, and compare with the simulator
  {
    const r = assemble(fs.readFileSync(path.join(chip, "test", "call.asm"), "utf8")), sim = new Sim();
    await board.clearMem();
    let b = await board.load(r.rom); await sim.load(r.rom); prime(sim, b);
    const addrs = r.rows.map((x) => x.addr).filter((a, i) => i % 3 === 1);
    await board.setBreakpoints(addrs); await sim.setBreakpoints(addrs);
    let hits = 0;
    for (let i = 0; i < 60; i++) {
      b = await board.run(100000, true); const s = await sim.run(100000, true);
      same("breakpoint run " + i, pick(b), pick(s));
      if (b.reason === "break") { hits++; if (!addrs.includes(b.pc)) { bad++; console.log("stopped at " + b.pc + ", not a breakpoint"); } }
      if (b.reason === "halt") break;
    }
    console.log("breakpoints: " + hits + " hits, ends " + b.reason);
    same("breakpoints were hit", hits > 3, true);
    await board.setBreakpoints([]);
  }

  // pokes, an input port and keys: a program that reads them back
  {
    const src = "loop: IN 0\n BZ loop\n ST R2\n IN 1\n ST R3\n STN\n IN 5\n ST R0\n LDI 2\n ST R1\n LDM\n OUT 3\n INC R0\n BR loop\n";
    const r = assemble(src), sim = new Sim();
    same("key program assembles", r.errors, []);
    await board.clearMem();
    let b = await board.load(r.rom); await sim.load(r.rom); prime(sim, b);
    for (const t of [board, sim]) { await t.poke(0x27, 9); await t.poke(0x28, 6); await t.setInput(5, 7); }
    for (const k of [[1, 4], [2, 3], [3, 1], [1, 9]]) {
      for (const t of [board, sim]) await t.key(k[0], k[1]);
      b = await board.run(500); const s = await sim.run(500);
      same("key " + k, pick(b), pick(s));
    }
    for (const t of [board, sim]) { await t.key(1, 1); await t.key(1, 2); await t.key(2, 4); }
    b = await board.run(2000); const s = await sim.run(2000);
    same("three queued keys", pick(b), pick(s));
    same("the keys reached the memory", [b.mem[0x41], b.mem[0x32], b.mem[0x13], b.mem[0x91], b.mem[0x11], b.mem[0x21], b.mem[0x42]], [4, 3, 1, 9, 1, 2, 4]);
    same("OUT 3 shows the poked cell", b.out[3], 9);
  }
  // the calculator: the same keys on the board and in the simulator
  {
    const r = assemble(fs.readFileSync(path.join(__dirname, "../examples/calc.asm"), "utf8")), sim = new Sim();
    await board.setInput(5, 0);                           // (left at 7 by the test above; the simulator here is new)
    await board.clearMem();
    let b = await board.load(r.rom); await sim.load(r.rom); prime(sim, b);
    const K = { "+": [2, 1], "-": [2, 2], "x": [2, 3], "/": [2, 4], "=": [3, 1], "C": [3, 2], ".": [3, 3], "~": [3, 4] };
    for (const seq of ["22/7=", "C12345678x0.5=", "C1.5~-0.25=", "C1/0="]) {
      for (const ch of seq) {
        const k = /\d/.test(ch) ? [1, Number(ch)] : K[ch];
        for (const t of [board, sim]) await t.key(k[0], k[1]);
        b = await board.run(60000); const s = await sim.run(60000);
        same("calculator " + seq + " at " + ch, pick(b), pick(s));
      }
      console.log("calculator " + seq + " -> OUT " + b.out.map((v) => v.toString(16)).join(""));
    }
  }
  await board.close();
  console.log(checks + " checks, " + bad + " failures");
  br.kill();
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log("FAILED: " + e.message); process.exit(1); });
