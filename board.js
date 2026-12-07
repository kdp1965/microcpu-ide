// SPDX-License-Identifier: Apache-2.0
// board.js - MicroCPU on a Tiny Tapeout demo board, through the board's
// MicroPython over a serial link (WebSerial in the browser, any byte pipe in
// Node).  It enters the raw REPL, finds out what the board carries (the FPGA
// breakout, or a chip and its shuttle), sends the FPGA its bitstream if it has
// none, loads the debug agent below and then is a target like sim.js: the
// agent is the host side of the chip (program, memory, ports, return
// addresses) and keeps the breakpoints.  Browser (global MCBoard) or Node.
(function (root, factory) {
  const m = factory();
  if (typeof module === "object" && module.exports) module.exports = m;
  else root.MCBoard = m;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const PROJECT = "tt_um_pettit_microcpu";
  const BLOCK = 4096;

  // The MicroPython side.  One PIO state machine gives a word its four clocks
  // (see host/microcpu_host.py in ttsky26e-um-pettit-microcpu); a compiled loop
  // feeds it from the program and stops at a halt, a breakpoint or a count.
  const BOARD_PY = String.raw`
import sys, time, json, micropython, rp2, select, binascii
from array import array
from machine import Pin
from ttboard.boot.demoboard_detect import DemoboardDetect
from ttboard.demoboard import DemoBoard
from ttboard.mode import RPMode
DemoboardDetect.probe()
tt = DemoBoard()
PROJECT = "%PROJECT%"
BITFILE = "/bitstreams/" + PROJECT + ".bin"
FPGA = type(tt.shuttle).__name__ == "FPGAMux"
# The gf180mcu MicroCPU (ttgf26e) has INCP and DECP on the codes F8..FF, one word each; in the sky130 one
# (ttsky26e) those are jumps, with an address word after them.  The FPGA carries this page's bitstream: the gf one.
GF = 1 if FPGA or not str(tt.shuttle.run).lower().startswith("ttsky") else 0
BLOCK = 4096
buf = bytearray(BLOCK)
mv = memoryview(buf)
hdr = memoryview(bytearray(2))
stdin = sys.stdin.buffer
poll = select.poll()
poll.register(sys.stdin, select.POLLIN)

def _recv(m, n):
    k = 0
    while k < n:
        k += stdin.readinto(m[k:n])

def _req(m):
    # ask the host for a block: it answers with a 2-byte length (0: the end) and the bytes
    sys.stdout.write("R\n")
    if not poll.poll(4000):
        raise OSError("host timeout")
    _recv(hdr, 2)
    n = hdr[0] | hdr[1] << 8
    if n:
        _recv(m, n)
    return n

def hello():
    # what is on the board, before anything is enabled
    bit = None
    if FPGA:
        try:
            n, crc = 0, 0
            with open(BITFILE, "rb") as f:
                while True:
                    k = f.readinto(buf)
                    if not k:
                        break
                    crc = binascii.crc32(mv[:k], crc)
                    n += k
            bit = [n, crc]
        except OSError:
            pass
    print("J " + json.dumps({"fpga": FPGA, "run": str(tt.shuttle.run), "has": hasattr(tt.shuttle, PROJECT), "bit": bit, "gf": GF}))

def putfile(path, n):
    # a file from the host (the FPGA bitstream)
    import os
    try:
        os.mkdir(path[:path.rfind("/")])
    except OSError:
        pass
    micropython.kbd_intr(-1)
    try:
        with open(path + ".part", "wb") as f:
            while n:
                k = _req(mv)
                if not k:
                    break
                f.write(mv[:k])
                n -= k
    finally:
        micropython.kbd_intr(3)
    if n == 0:                           # whole: only then does it replace the old one
        try:
            os.remove(path)
        except OSError:
            pass
        os.rename(path + ".part", path)
    sys.stdout.write("DONE\n")

H = 2                                    # a half-clock, in PIO cycles
def _mk(H):                              # (a PIO program sees only the variables of the function around it)
    @rp2.asm_pio(out_init=(rp2.PIO.OUT_LOW,) * 8, sideset_init=rp2.PIO.OUT_LOW,
                 out_shiftdir=rp2.PIO.SHIFT_RIGHT, in_shiftdir=rp2.PIO.SHIFT_RIGHT,
                 autopull=True, pull_thresh=32, autopush=True, push_thresh=32)
    def _word():
        wrap_target()
        out(pins, 8).side(0)[H - 1]     # phase 0: the instruction.  It waits here, clk low, for the next word
        nop().side(1)[H - 2]            # the first edge: phase 1
        in_(pins, 8).side(1)            # R3, R2
        out(pins, 8).side(0)[H - 1]     # phase 1
        nop().side(1)[H - 1]
        out(pins, 8).side(0)[H - 1]     # phase 2
        nop().side(1)[H - 2]            # the third edge: phase 3
        in_(pins, 8).side(1)            # the flags
        out(pins, 8).side(0)[H - 2]     # phase 3
        in_(pins, 8).side(0)            # A and PC[11:8]
        nop().side(1)[H - 2]            # the fourth edge: the instruction is done
        in_(pins, 8).side(1)            # R1, R0: the first word goes
        nop().side(0)[H - 2]
        in_(pins, 8).side(0)            # PC[7:0]
        push().side(0)
        wrap()
    return _word
_word = _mk(H)

rom = array("H", [0] * 4096)
mem = bytearray(256)
out = bytearray(10)
inp = bytearray(15)
bp = bytearray(4096)
stack = array("H", [0] * 64)
# pc, R1:R0, A, flags (Z, C), R3:R2 as the pins gave them, the last instruction, the stack pointer,
# why it stopped (0 the count, 1 halt, 2 breakpoint, 3 a key was taken), instructions, words, skip
st = array("I", [0] * 12)
G = {"n": 0, "sm": None, "total": 0, "keys": [], "gf": GF}

@micropython.viper
def _loop(n: int, limit: int):
    txf = ptr32(0x50300010); rxf = ptr32(0x50300020); fstat = ptr32(0x50300004)
    r16 = ptr16(rom); m = ptr8(mem); o = ptr8(out); ip = ptr8(inp); s = ptr32(st); sk = ptr16(stack); b = ptr8(bp)
    pc = int(s[0]); r = int(s[1]); a = int(s[2]); ui = int(s[5]); sp = int(s[6]); skip = int(s[10])
    fl = int(s[3]); r32 = int(s[4]); gf = int(s[11])
    pend = 0; x = 0; x2 = 0; count = 0; words = 0; u = 0; w = 0; reason = 0; port = 0
    while True:
        if pend == 0:
            if count >= limit:
                break
            if b[pc] and skip == 0:
                reason = 2
                break
            count += 1
        skip = 0
        words += 1
        if pc < n:
            w = r16[pc]
        else:
            w = 0xA0 | (pc & 15)
        port = 16
        if pend:
            if ui == 0xF6:                          # RET
                sp = (sp - 1) & 63; w = sk[sp]
            elif ui == 0xF7:                        # JPX
                w = (a << 8) | r
            u = (w & 7) | (((w >> 3) & 7) << 8) | (((w >> 6) & 7) << 16) | (((w >> 9) & 7) << 24)
        else:
            ui = w & 0xFF
            if (ui >> 4) == 0xE:
                if (ui & 15) == 15:
                    ui = 0xE0 | (m[r] & 15)
                else:
                    port = ui & 15
                    ui = 0xE0 | (ip[port] & 15)
            elif ui == 0xF5:                        # CALL
                sk[sp] = (pc + 2) & 0xFFF; sp = (sp + 1) & 63
            u = ui * 0x01010101
        txf[0] = u
        while fstat[0] & 0x100:
            pass
        x = rxf[0]
        while fstat[0] & 0x100:
            pass
        x2 = rxf[0]
        a = (x >> 20) & 15; r = (x >> 24) & 0xFF; fl = (x >> 12) & 3; r32 = x & 0xFF
        npc = (((x >> 16) & 15) << 8) | ((x2 >> 24) & 0xFF)
        if pend:
            pend = 0
        else:
            if (ui >> 4) == 9 and (ui & 15) >= 4:
                if (ui & 15) == 15:
                    m[r] = a
                elif (ui & 15) == 14:
                    m[r32] = a                      # STN: {R3, R2}
                else:
                    o[(ui & 15) - 4] = a
            if port == 1 and ip[0]:
                ip[0] = 0; reason = 3               # the key was taken: the next one is Python's to give
            if npc == pc:
                reason = 1
            if (ui >> 4) == 0xF and ((ui & 8) == 0 or gf == 0):    # a jump: its address is next (F8..FF on gf: INCP, DECP)
                pend = 1
        pc = npc
        if reason and pend == 0:
            break
    s[0] = pc; s[1] = r; s[2] = a; s[3] = fl; s[4] = r32; s[5] = ui; s[6] = sp; s[7] = reason; s[8] = count; s[9] = words

def _nextkey():
    if inp[0] == 0 and G["keys"]:
        k = G["keys"].pop(0)
        inp[1] = k[1]; inp[0] = k[0]

def _chipreset():
    sm = G["sm"]
    sm.active(0)
    tt.reset_project(True)
    sm.restart()
    while sm.rx_fifo():
        sm.get()
    sm.active(1)                         # it stops at the first out, clk low
    tt.reset_project(False)

def reset():
    # the chip's reset clears only the PC.  One word that changes nothing (a branch to
    # the next address) shows the registers and the flags as they are; then the reset again
    _chipreset()
    sm = G["sm"]
    sm.put(0xA1A1A1A1)
    x = sm.get(); sm.get()
    _chipreset()
    for i in range(12):
        st[i] = 0
    st[11] = G["gf"]
    for i in range(10):
        out[i] = 0
    G["keys"] = []
    inp[0] = 0; inp[1] = 0
    st[1] = (x >> 24) & 0xFF; st[2] = (x >> 20) & 15; st[3] = (x >> 12) & 3; st[4] = x & 0xFF; st[5] = 0xA1
    G["total"] = 0
    show()

def start():
    # enable the project (on the FPGA: load its bitstream), and take its clock and inputs
    if G["sm"]:
        stop()
    getattr(tt.shuttle, PROJECT).enable()
    tt.clock_project_stop()
    tt.mode = RPMode.ASIC_RP_CONTROL
    clk = tt.pins.rp_projclk.gpio_num; ui = tt.pins.ui_in0.gpio_num; uo = tt.pins.uo_out0.gpio_num
    if max(clk, ui + 7, uo + 7) > 31:
        rp2.PIO(1).gpio_base(Pin(16))
    G["sm"] = rp2.StateMachine(4, _word, freq=4_000_000, out_base=Pin(ui), in_base=Pin(uo), sideset_base=Pin(clk))
    print("J " + json.dumps({"clock": 4000000 // (2 * H)}))
    reset()

def setgf(v):
    # which MicroCPU this is, when the page knows better (an FPGA left with another bitstream)
    G["gf"] = v; st[11] = v

def stop():
    if G["sm"]:
        G["sm"].active(0)
        rp2.PIO(1).remove_program(_word)
        G["sm"] = None

def show():
    # R3:R2 are on the pins as they were before the instruction, bit 0 of one it writes already new
    ui = st[5]; r32 = st[4]; a = st[2]
    if (ui >> 4) == 8 and (ui & 12):
        k = ui & 3; f = (ui >> 2) & 3
        if k >= 2:
            old = ((r32 >> (4 * (k - 2))) & 15) ^ (0 if f == 1 else 1)
            v = a if f == 1 else (old + (1 if f == 2 else 15)) & 15
            r32 = (r32 & (0x0F if k == 3 else 0xF0)) | (v << (4 * (k - 2)))
    elif (ui & 0xF8) == 0xF8 and G["gf"] and (ui & 2):
        # INCP, DECP of {R3, R2} (or, not for programs, of R3 alone): both have their new bit 0 on the pins
        dec = ui & 4; step = 15 if dec else 1
        if ui & 1:
            r3 = (((r32 >> 4) ^ 1) + step) & 15; r2 = r32 & 15
        else:
            old2 = (r32 & 15) ^ 1
            t = 1 if old2 == (0 if dec else 15) else 0
            r2 = (old2 + step) & 15; r3 = (((r32 >> 4) ^ t) + step * t) & 15
        r32 = (r3 << 4) | r2
    sys.stdout.write("S %x %x %x %x %x %x %x %x %x|" % (st[0], st[2], st[3], st[1], r32, st[6], st[7], G["total"], len(G["keys"])))
    sys.stdout.write(binascii.hexlify(out).decode() + "|" + binascii.hexlify(inp).decode() + "|")
    sys.stdout.write(binascii.hexlify(mem).decode() + "|")
    sys.stdout.write(",".join("%x" % stack[i] for i in range(st[6])) + "\n")

def run(limit, skip=0):
    st[10] = skip
    reason = 0
    while True:
        _loop(G["n"], limit)
        G["total"] += st[9]
        limit -= st[8]
        reason = st[7]
        if reason != 3:
            break
        _nextkey()
        if limit <= 0:
            reason = 0
            break
        st[10] = 0
    st[7] = reason
    show()

def setrom(off, h):
    b = binascii.unhexlify(h)
    for i in range(len(b) // 2):
        rom[off + i] = b[2 * i] | (b[2 * i + 1] << 8)

def romlen(n):
    G["n"] = n
    reset()

def bps(h):
    for i in range(4096):
        bp[i] = 0
    b = binascii.unhexlify(h)
    for i in range(len(b) // 2):
        bp[(b[2 * i] | (b[2 * i + 1] << 8)) & 0xFFF] = 1

def poke(a, v):
    mem[a & 255] = v & 15

def clr():
    for i in range(256):
        mem[i] = 0

def setin(p, v):
    inp[p] = v & 15

def key(c, v):
    G["keys"].append((c & 15, v & 15))
    _nextkey()

hello()
`;

  const enc = new TextEncoder(), dec = new TextDecoder();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const REASONS = ["limit", "halt", "break", "limit"];

  class Board {
    // io: { write(Uint8Array) -> Promise }.  Feed received bytes to feed().
    constructor(io, log) {
      this.io = io;
      this.log = log || (() => {});
      this.rx = new Uint8Array(0);
      this.waiter = null;
      this.info = null;
      this.name = "Board";
      this.chain = Promise.resolve();
      this.last = null;
    }

    feed(chunk) {
      const n = new Uint8Array(this.rx.length + chunk.length);
      n.set(this.rx); n.set(chunk, this.rx.length);
      this.rx = n;
      if (this.waiter) { const w = this.waiter; this.waiter = null; w(); }
    }

    async _wait(ms) {
      let timer;
      await new Promise((res) => { this.waiter = res; timer = setTimeout(res, ms); });
      clearTimeout(timer);
      this.waiter = null;
    }

    // up to and including the first occurrence of any of the byte strings
    async readUntil(pats, timeoutMs) {
      const list = (Array.isArray(pats) ? pats : [pats]).map((p) => (typeof p === "string" ? enc.encode(p) : p));
      const end = Date.now() + timeoutMs;
      let from = 0;
      for (;;) {
        const b = this.rx;
        for (let i = from; i < b.length; i++) {
          for (const p of list) {
            if (i + 1 >= p.length) {
              let ok = true;
              for (let k = 0; k < p.length; k++) if (b[i + 1 - p.length + k] !== p[k]) { ok = false; break; }
              if (ok) { this.rx = b.slice(i + 1); return b.slice(0, i + 1); }
            }
          }
        }
        from = b.length;
        const left = end - Date.now();
        if (left <= 0) throw new Error("timeout waiting for the board to say " + JSON.stringify(dec.decode(list[0])) + " (" + dec.decode(b.slice(-80)).trim() + ")");
        await this._wait(left);
      }
    }

    async write(data) { await this.io.write(typeof data === "string" ? enc.encode(data) : data); }

    async _tryRaw(ms) {
      await this.write("\r\x03\x03");
      await sleep(150);
      this.rx = new Uint8Array(0);
      await this.write("\r\x01");
      await this.readUntil("raw REPL; CTRL-B to exit\r\n", ms);
    }

    // a soft reset in the raw REPL: a clean interpreter
    async softReset() {
      await this.readUntil(">", 3000);
      await this.write("\x04");
      await this.readUntil("soft reboot\r\n", 3000);
      await this.readUntil("raw REPL; CTRL-B to exit\r\n", 8000);
    }

    async enterRaw() {
      try { await this._tryRaw(4000); return; } catch (e) { /* perhaps it is waiting for a block */ }
      await this.write(new Uint8Array(BLOCK + 2));        // completes a block, then says "the end"
      await sleep(500);
      await this._tryRaw(8000);
    }

    async execStart(code) {
      await this.readUntil(">", 5000);
      const b = enc.encode(code);
      for (let i = 0; i < b.length; i += 256) { await this.write(b.subarray(i, i + 256)); if (i + 256 < b.length) await sleep(8); }
      await this.write("\x04");
      const ok = await this.readUntil("OK", 5000);
      if (ok.length < 2) throw new Error("the board did not accept the code");
    }

    // the rest of a command's output and its error text
    async execEnd(timeoutMs) {
      const out = await this.readUntil("\x04", timeoutMs);
      const err = await this.readUntil("\x04", 5000);
      const e = dec.decode(err.slice(0, -1)).trim();
      if (e) throw new Error(e.split("\n").slice(-1)[0] + (e.includes("\n") ? "  [" + e.split("\n").slice(-2, -1)[0].trim() + "]" : ""));
      return dec.decode(out.slice(0, -1));
    }

    async exec(code, timeoutMs) {
      await this.execStart(code);
      return this.execEnd(timeoutMs || 10000);
    }

    // a line of the running command's output; throws its error if it ended
    async line(timeoutMs) {
      const b = await this.readUntil(["\n", "\x04"], timeoutMs);
      if (b[b.length - 1] === 4) {
        const err = await this.readUntil("\x04", 5000);
        throw new Error(dec.decode(err.slice(0, -1)).trim().split("\n").slice(-1)[0] || "the board stopped");
      }
      return dec.decode(b).trim();
    }

    _json(out) {
      const j = out.split("\n").map((l) => l.trim()).find((l) => l.startsWith("J "));
      if (!j) throw new Error("no answer from the board: " + out.slice(-200));
      return JSON.parse(j.slice(2));
    }

    // cfg: { bitstream: { crc, bytes } or null,
    //        confirm(text) -> Promise<bool>: asked before a design that is running is replaced
    //        and before a bitstream file is overwritten,
    //        progress(sent, total): of the bitstream upload }
    // -> info: { machine, fpga, run, has, bit, clock, uploaded, running }
    async connect(cfg) {
      const code = BOARD_PY.replace("%PROJECT%", PROJECT);
      const ask = cfg.confirm || (async () => true);
      await this.enterRaw();
      // the microcontroller: the agent is written for the RP2350 of the version 3 demo board
      const mo = /M (.*)/.exec(await this.exec("import sys\nprint('M', sys.implementation._machine)\n", 5000));
      const machine = mo ? mo[1].trim() : "";
      if (/RP2040/i.test(machine)) throw new Error("this board has an RP2040 (" + machine + "): the MicroCPU IDE needs a demo board with an RP2350");
      if (!/RP2350/i.test(machine)) throw new Error("this is not an RP2350 board (" + (machine || "it did not name its processor") + ")");
      this.log(machine);
      // what the board is running now, from the interpreter as it stands
      let running = "";
      try {
        const o = await this.exec("try:\n print('E', tt.shuttle.enabled)\nexcept Exception as e:\n print('E')\n", 5000);
        const m = /E <\w+ ([\w.]+)>/.exec(o) || /E (\w+)/.exec(o);
        if (m && m[1] !== "None") running = m[1];
      } catch (e) { /* no SDK objects yet */ }
      if (running && running !== PROJECT &&
          !(await ask("The board is running " + running + ". Replace it with " + PROJECT + "?"))) {
        throw new Error("left " + running + " running");
      }
      await this.softReset();
      let a;
      try { a = this._json(await this.exec(code, 30000)); } catch (e) {
        if (/ImportError|ttboard/.test(e.message)) throw new Error("this is not a Tiny Tapeout demo board (no ttboard SDK on it)");
        throw e;
      }
      this.log(a.fpga ? "Tiny Tapeout demo board with the FPGA breakout" : "Tiny Tapeout demo board with a chip of shuttle " + a.run);
      const bs = cfg.bitstream;
      const same = () => a.bit && bs && a.bit[0] === bs.bytes.length && a.bit[1] === bs.crc;
      let skipped = false;
      if (a.fpga && bs && a.bit && !same() &&
          !(await ask("The board already has a " + PROJECT + " bitstream that differs from this page's (" + a.bit[0] + " bytes). Overwrite it?"))) {
        skipped = true;
      }
      if (a.fpga && bs && !skipped && !same()) {
        this.log(a.bit ? "Updating the bitstream on the board" : "The FPGA board has no " + PROJECT + " bitstream: uploading it");
        await this.execStart("putfile(BITFILE," + bs.bytes.length + ")");
        let pos = 0;
        await this._feedBlocks((max) => { const b = bs.bytes.subarray(pos, pos + max); pos += b.length; return b; },
                               (sent) => { if (cfg.progress) cfg.progress(sent, bs.bytes.length); });
        await this.softReset();                           // the board lists its bitstreams when it starts
        a = this._json(await this.exec(code, 30000));
        if (!same()) throw new Error("the bitstream did not arrive intact");
        this.log("Bitstream uploaded (" + bs.bytes.length + " bytes)");
        a.uploaded = true;
      }
      if (!a.has) {
        throw new Error(a.fpga ? "the FPGA board has no bitstream for " + PROJECT + " and this page has none to send"
                               : "the chip on this board (shuttle " + a.run + ") has no project " + PROJECT);
      }
      if (a.fpga && skipped) {
        // the bitstream that was kept is not this page's: take it for the first MicroCPU, without INCP and DECP
        a.gf = 0;
        await this.exec("setgf(0)", 5000);
      }
      this.variant = a.gf ? "gf" : "sky";
      this.log(a.fpga ? "Programming the FPGA with " + PROJECT : "Enabling " + PROJECT);
      const out = await this.exec("start()", 30000);
      this.info = Object.assign(a, this._json(out), { running, machine });
      this.last = this._state(out);
      this.name = a.fpga ? "FPGA board" : "Chip (" + a.run + ")";
      return this.info;
    }

    // answer the board's block requests from source(max) -> Uint8Array (empty: the end)
    async _feedBlocks(source, onSent) {
      let sent = 0, ended = false;
      for (;;) {
        const l = await this.line(15000);
        if (l === "R") {
          const blk = ended ? new Uint8Array(0) : source(BLOCK);
          if (!blk.length) ended = true;
          const msg = new Uint8Array(2 + blk.length);
          msg[0] = blk.length & 255; msg[1] = blk.length >> 8;
          msg.set(blk, 2);
          await this.write(msg);
          sent += blk.length;
          if (onSent) onSent(sent);
        } else if (l === "DONE") break;
      }
      await this.execEnd(5000);
      return sent;
    }

    _state(out) {
      const l = out.split("\n").map((x) => x.trim()).find((x) => x.startsWith("S "));
      if (!l) throw new Error("no state from the board: " + out.slice(-200));
      const part = l.slice(2).split("|");
      const v = part[0].split(" ").map((x) => parseInt(x, 16));
      const nib = (h) => { const b = []; for (let i = 0; i < h.length; i += 2) b.push(parseInt(h.substr(i, 2), 16) & 15); return b; };
      return { pc: v[0], a: v[1], z: (v[2] >> 1) & 1, c: v[2] & 1, r: [v[3] & 15, v[3] >> 4, v[4] & 15, v[4] >> 4], sp: v[5],
               reason: REASONS[v[6]], total: v[7], keys: v[8], out: nib(part[1]), inp: nib(part[2]), mem: Uint8Array.from(nib(part[3])),
               stack: part[4] ? part[4].split(",").map((x) => parseInt(x, 16)) : [] };
    }

    // one command at a time, in the order asked
    _cmd(code, wantState, timeoutMs) {
      const p = this.chain.then(async () => {
        const out = await this.exec(code, timeoutMs || 10000);
        if (wantState) this.last = this._state(out);
        return this.last;
      });
      this.chain = p.catch(() => {});
      return p;
    }

    // ---- the target interface (see sim.js)
    async load(rom) {
      const per = 240;
      for (let off = 0; off < rom.length; off += per) {
        let h = "";
        for (const w of rom.slice(off, off + per)) h += (w & 255).toString(16).padStart(2, "0") + ((w >> 8) & 15).toString(16).padStart(2, "0");
        await this._cmd("setrom(" + off + ",'" + h + "')");
      }
      return this._cmd("romlen(" + rom.length + ")", true);
    }
    reset() { return this._cmd("reset()", true); }
    run(n, skipFirst) { return this._cmd("run(" + n + "," + (skipFirst ? 1 : 0) + ")", true, 30000); }
    state() { return this._cmd("show()", true); }
    setBreakpoints(list) {
      let h = "";
      for (const a of list) h += (a & 255).toString(16).padStart(2, "0") + ((a >> 8) & 15).toString(16).padStart(2, "0");
      return this._cmd("bps('" + h + "')");
    }
    poke(addr, v) { return this._cmd("poke(" + addr + "," + v + ")"); }
    clearMem() { return this._cmd("clr()"); }
    setInput(port, v) { return this._cmd("setin(" + port + "," + v + ")"); }
    key(cls, v) { return this._cmd("key(" + cls + "," + v + ")"); }
    async close() { try { await this._cmd("stop()"); } catch (e) { /* the link may be gone */ } }
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c ^= bytes[i];
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  return { Board, PROJECT, BOARD_PY, crc32 };
});
