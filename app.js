// SPDX-License-Identifier: Apache-2.0
// app.js - the IDE: the editor, the assembler, a target (the simulator, or a
// board over Web Serial) and the panels that show its state.
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const hex = (v, w) => v.toString(16).toUpperCase().padStart(w || 1, "0");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const STORE = "microcpu-ide.source";
  const STORE_CHIP = "microcpu-ide.chip";

  const sim = new MCSim.Sim();
  const S = {
    target: sim, board: null, port: null, reader: null, writer: null,
    asm: null,              // of the text in the editor
    loaded: null,           // the assembly that is in the target
    loadedText: null,
    bpLines: [],
    running: false, stop: false, loop: null, busy: false,
    state: null, shown: null,
    sel: 0,                 // the selected memory cell
    variant: "gf",          // which MicroCPU: "gf" (INCP and DECP) or "sky"; a board says which it is
  };

  function log(text, cls) {
    const d = document.createElement("div");
    if (cls) d.className = cls;
    d.textContent = new Date().toTimeString().slice(0, 8) + "  " + text;
    $("log").appendChild(d);
    while ($("log").childNodes.length > 200) $("log").removeChild($("log").firstChild);
    $("log").scrollTop = $("log").scrollHeight;
  }

  // one thing at a time on the target, in the order asked
  let chain = Promise.resolve();
  function op(fn) {
    const p = chain.then(fn);
    chain = p.catch(() => {});
    return p;
  }

  // ---------------------------------------------------------------- the editor and the assembler
  let asmTimer = null;
  const editor = new MCEditor.Editor($("editor"), {
    mnemonics: MCAsm.MNEMONICS,
    onChange: (text) => {
      try { localStorage.setItem(STORE, text); } catch (e) { /* private window */ }
      clearTimeout(asmTimer);
      asmTimer = setTimeout(assembleNow, 150);
      updateButtons();
    },
    onBreakpoints: (lines) => { S.bpLines = lines; sendBreakpoints(); },
  });

  const dirty = () => S.loadedText !== editor.getValue();

  function assembleNow() {
    clearTimeout(asmTimer);
    S.asm = MCAsm.assemble(editor.getValue(), S.variant);
    editor.setListing(S.asm.rows, S.asm.errors);
    const e = S.asm.errors, el = $("asm");
    if (e.length) {
      el.className = "bad";
      el.textContent = "line " + (e[0].line + 1) + ": " + e[0].msg + (e.length > 1 ? "  (+" + (e.length - 1) + " more)" : "");
      el.title = e.map((x) => "line " + (x.line + 1) + ": " + x.msg).join("\n");
    } else {
      el.className = "";
      el.textContent = S.asm.rom.length + " words of 4096";
      el.title = "";
    }
    showPc();
    updateButtons();
  }
  $("asm").onclick = () => { if (S.asm && S.asm.errors.length) editor.focusLine(S.asm.errors[0].line); };

  // the breakpoints are lines; the target wants the addresses the loaded program has there
  function sendBreakpoints() {
    if (!S.loaded || dirty()) return;
    const addrs = S.bpLines.map((l) => S.loaded.lineAddr[l]).filter((a) => a !== undefined && a >= 0);
    op(() => S.target.setBreakpoints(addrs)).catch(fail);
  }

  function showPc(reveal) {
    const st = S.state;
    const line = st && S.loaded && !dirty() && st.pc in S.loaded.addrLine ? S.loaded.addrLine[st.pc] : -1;
    editor.setPc(line, reveal);
  }

  // ---------------------------------------------------------------- the panels
  const REGS = ["PC", "A", "C", "Z", "R0", "R1", "R2", "R3"];
  $("regs").innerHTML = REGS.map((n) => '<div class="reg' + (n === "PC" ? " pc" : n === "C" || n === "Z" ? " flag" : "") + '" id="reg' + n + '"><b>' + n + "</b><span>–</span></div>").join("");

  // seven segments: a top, b and c right, d bottom, e and f left, g middle
  const SEG = { a: "M5 2h14l-3 4H8z", b: "M20 3l3 3v14l-3 3-2-3V6z", c: "M20 25l3 3v14l-3 3-2-4V28z", d: "M5 46h14l-3-4H8z",
                e: "M4 25l2 3v13l-2 4-3-3V28z", f: "M4 3l2 3v14l-2 3-3-3V6z", g: "M6 24l2-2.5h8l2 2.5-2 2.5H8z" };
  const GLYPH = ["abcdef", "bc", "abdeg", "abcdg", "bcfg", "acdfg", "acdefg", "abc", "abcdefg", "abcdfg", "g", "adefg", "eg", "cdeg", "d", ""];
  {
    let h = '<div id="flags"><span id="fMinus">−</span><span id="fErr">E</span><span id="fMem">M</span></div>';
    for (let d = 7; d >= 0; d--) {
      h += '<svg viewBox="0 0 30 48" id="dig' + d + '">' + Object.keys(SEG).map((k) => '<path class="seg" data-s="' + k + '" d="' + SEG[k] + '"/>').join("") +
        '<circle class="seg" data-s="p" cx="27" cy="44" r="2.4"/></svg>';
    }
    $("display").innerHTML = h;
    const K = [["7", 1, 7], ["8", 1, 8], ["9", 1, 9], ["÷", 2, 4, "op"], ["C", 3, 2, "cmd"],
               ["4", 1, 4], ["5", 1, 5], ["6", 1, 6], ["×", 2, 3, "op"], ["±", 3, 4, "cmd"],
               ["1", 1, 1], ["2", 1, 2], ["3", 1, 3], ["−", 2, 2, "op"], ["=", 3, 1, "cmd", "grid-row: span 2"],
               ["0", 1, 0], [".", 3, 3, "cmd"], ["√", 3, 5, "cmd"], ["+", 2, 1, "op"]];
    $("keys").innerHTML = K.map((k) => '<button class="' + (k[3] || "") + '" data-c="' + k[1] + '" data-v="' + k[2] + '"' + (k[4] ? ' style="' + k[4] + '"' : "") + ">" + k[0] + "</button>").join("");
  }
  const KEYMAP = { "+": [2, 1], "-": [2, 2], "*": [2, 3], "x": [2, 3], "/": [2, 4], "=": [3, 1], "Enter": [3, 1], "c": [3, 2], "C": [3, 2],
                   "Escape": [3, 2], ".": [3, 3], ",": [3, 3], "_": [3, 4], "r": [3, 5], "R": [3, 5] };
  function pressKey(c, v) {
    op(() => S.target.key(c, v)).then(refreshIfIdle).catch(fail);
  }
  $("keys").addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) pressKey(Number(b.dataset.c), Number(b.dataset.v)); });
  $("calc").addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let k = null;
    if (/^[0-9]$/.test(e.key)) k = [1, Number(e.key)]; else if (e.key in KEYMAP) k = KEYMAP[e.key];
    if (k) { e.preventDefault(); pressKey(k[0], k[1]); }
  });

  {
    let h = "<b>IN</b>";
    for (let p = 0; p < 15; p++) h += '<div class="port' + (p < 2 ? " key" : "") + '"><small>' + p + '</small><input id="in' + p + '" maxlength="1" value="0" aria-label="Input port ' + p + '"' + (p < 2 ? ' title="The keypad (port ' + p + ')"' : "") + "></div>";
    $("inp").innerHTML = h;
    h = "<b>OUT</b>";
    for (let p = 0; p < 10; p++) h += '<div class="port" id="outp' + p + '"><small>' + p + '</small><span>0</span></div>';
    $("out").innerHTML = h;
    $("inp").addEventListener("input", (e) => {
      const p = Number(e.target.id.slice(2)), v = parseInt(e.target.value, 16);
      if (!(v >= 0 && v <= 15)) return;
      e.target.value = hex(v);
      e.target.select();
      op(() => S.target.setInput(p, v)).then(refreshIfIdle).catch(fail);
    });
    $("inp").addEventListener("focusin", (e) => { if (e.target.select) e.target.select(); });
  }

  {
    let h = "<tr><th></th>";
    for (let c = 0; c < 16; c++) h += "<th>" + hex(c) + "</th>";
    h += "</tr>";
    for (let r = 0; r < 16; r++) {
      h += "<tr><th>" + hex(r) + "x</th>";
      for (let c = 0; c < 16; c++) h += '<td id="m' + (r * 16 + c) + '" class="zero">0</td>';
      h += "</tr>";
    }
    $("ram").innerHTML = h;
    const select = (a) => {
      $("m" + S.sel).classList.remove("sel");
      S.sel = a & 255;
      $("m" + S.sel).classList.add("sel");
    };
    $("ram").addEventListener("mousedown", (e) => { const td = e.target.closest("td"); if (td) select(Number(td.id.slice(1))); });
    $("ram").addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const move = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -16, ArrowDown: 16 }[e.key];
      if (move) { e.preventDefault(); select(S.sel + move); return; }
      if (/^[0-9a-fA-F]$/.test(e.key)) {
        e.preventDefault();
        const a = S.sel, v = parseInt(e.key, 16);
        select(a + 1);
        op(() => S.target.poke(a, v)).then(refreshIfIdle).catch(fail);
      }
    });
    select(0);
  }
  $("clear").onclick = () => op(() => S.target.clearMem()).then(refreshIfIdle).catch(fail);

  // final: the target has stopped (the changes since the last stop are marked)
  function render(st, final) {
    S.state = st;
    const prev = S.shown;
    const vals = { PC: hex(st.pc, 3), A: hex(st.a), C: st.c, Z: st.z, R0: hex(st.r[0]), R1: hex(st.r[1]), R2: hex(st.r[2]), R3: hex(st.r[3]) };
    const old = prev && { PC: hex(prev.pc, 3), A: hex(prev.a), C: prev.c, Z: prev.z, R0: hex(prev.r[0]), R1: hex(prev.r[1]), R2: hex(prev.r[2]), R3: hex(prev.r[3]) };
    for (const n of REGS) {
      const el = $("reg" + n);
      el.lastChild.textContent = vals[n];
      el.classList.toggle("chg", !!(final && old && n !== "PC" && String(old[n]) !== String(vals[n])));
    }
    const m = (st.r[1] << 4) | st.r[0], n2 = (st.r[3] << 4) | st.r[2];
    const ret = st.stack.length ? st.stack.map((a) => hex(a, 3)).reverse().join(" ") : "none";
    $("info").innerHTML = "<span>{R1, R0}</span><b>0x" + hex(m, 2) + " = " + m + "</b><span>return addresses</span><b title=\"" + ret + "\">" + ret + "</b>" +
      "<span>{R3, R2}</span><b>0x" + hex(n2, 2) + " = " + n2 + "</b>" +
      "<span>words given</span><b>" + st.total.toLocaleString("en-US") + (st.keys ? " (" + st.keys + " keys)" : "") + "</b>";
    const rom = S.loaded ? S.loaded.rom : [];
    $("next").textContent = final && st.pc < rom.length ? "next: " + MCAsm.disasm(rom[st.pc], rom[st.pc + 1], S.variant) : "";

    for (let d = 0; d < 8; d++) {
      const g = GLYPH[st.out[d] & 15];
      for (const p of $("dig" + d).childNodes) {
        const s = p.dataset.s;
        p.classList.toggle("on", s === "p" ? st.out[8] === d : g.includes(s));
      }
    }
    $("fMinus").classList.toggle("on", !!(st.out[9] & 1));
    $("fErr").classList.toggle("on", !!(st.out[9] & 2));
    $("fMem").classList.toggle("on", !!(st.out[9] & 4));
    for (let p = 0; p < 10; p++) {
      const el = $("outp" + p);
      el.lastChild.textContent = hex(st.out[p]);
      el.classList.toggle("chg", !!(final && prev && prev.out[p] !== st.out[p]));
    }
    for (let p = 0; p < 15; p++) { const el = $("in" + p); if (document.activeElement !== el) el.value = hex(st.inp[p]); }
    for (let a = 0; a < 256; a++) {
      const el = $("m" + a), v = st.mem[a];
      const t = hex(v);
      if (el.textContent !== t) el.textContent = t;
      el.className = (v ? "" : "zero") + (a === m ? " m" : "") + (a === n2 ? " n" : "") + (final && prev && prev.mem[a] !== v ? " chg" : "") + (a === S.sel ? " sel" : "");
    }
    if (final) S.shown = st;
  }

  async function refreshIfIdle() {
    if (S.running) return;
    const st = await op(() => S.target.state());
    render(st, true);
  }

  function setStatus(text, cls) { const el = $("status"); el.textContent = text; el.className = cls || ""; }

  function stopped(st) {
    if (st.reason === "halt") setStatus("Halted at 0x" + hex(st.pc, 3), "halt");
    else if (st.reason === "break") setStatus("Breakpoint at 0x" + hex(st.pc, 3), "break");
    else setStatus("Stopped at 0x" + hex(st.pc, 3));
  }

  function updateButtons() {
    const errors = !S.asm || S.asm.errors.length > 0;
    $("load").disabled = S.busy || errors;
    $("load").classList.toggle("stale", !!S.loaded && dirty());
    $("load").textContent = S.loaded && dirty() ? "Load changes" : "Load";
    $("run").disabled = S.busy || (!S.running && errors && (!S.loaded || dirty()));
    $("run").textContent = S.running ? "❚❚ Pause" : "▶ Run";
    $("run").classList.toggle("on", S.running);
    $("step").disabled = S.busy || S.running || (errors && (!S.loaded || dirty()));
    $("reset").disabled = S.busy || !S.loaded;
    $("connect").disabled = S.busy || !("serial" in navigator);
    $("connect").textContent = S.board ? "Disconnect" : "Connect board";
    if (!("serial" in navigator)) $("connect").title = "This browser has no Web Serial: use Chrome or Edge on a computer";
  }

  function fail(e) {
    log(e.message || String(e), "err");
    if (S.board && /timeout|closed|lost|device|writ/i.test(e.message || "")) disconnect(true);
  }

  // ---------------------------------------------------------------- load, run, step, reset
  async function pause() {
    if (!S.running) return;
    S.stop = true;
    await S.loop;
  }

  async function load() {
    assembleNow();
    if (S.asm.errors.length) { setStatus("Fix the errors first", "halt"); return false; }
    await pause();
    const a = S.asm, text = editor.getValue();
    try {
      const st = await op(() => S.target.load(a.rom));
      S.loaded = a; S.loadedText = text; S.shown = null;
      sendBreakpoints();
      render(st, true);
      showPc(true);
      setStatus("Loaded " + a.rom.length + " words: at 0x000");
      log("Loaded " + a.rom.length + " words into the " + S.target.name.toLowerCase());
    } catch (e) { fail(e); return false; }
    updateButtons();
    return true;
  }

  // up to `rate` instructions a second (0: as fast as the target goes), until a halt, a breakpoint or pause()
  async function runLoop() {
    S.running = true; S.stop = false;
    updateButtons();
    setStatus("Running", "run");
    editor.setPc(-1);
    let first = true, chunk = S.board ? 2000 : 20000, st = S.state;
    try {
      while (!S.stop) {
        const rate = Number($("speed").value);
        const t = performance.now();
        const n = rate ? Math.max(1, Math.round(rate / 20)) : chunk;
        st = await op(() => S.target.run(n, first));
        first = false;
        render(st, false);
        if (st.reason !== "limit") break;
        const took = performance.now() - t;
        if (rate) {
          if (n <= 5) showPc(true);
          await sleep(Math.max(0, (1000 * n) / rate - took));
        } else {
          chunk = Math.max(500, Math.min(S.board ? 60000 : 2000000, Math.round((chunk * (S.board ? 60 : 14)) / Math.max(took, 1))));
          await sleep(0);
        }
      }
    } catch (e) { fail(e); }
    S.running = false;
    if (st) { render(st, true); stopped(st); showPc(true); }
    updateButtons();
  }

  async function run() {
    if (S.running) { await pause(); return; }
    if ((!S.loaded || dirty()) && !(await load())) return;
    S.loop = runLoop();
  }

  async function step() {
    if (S.running) return;
    if (!S.loaded || dirty()) { await load(); return; }
    try {
      const st = await op(() => S.target.run(1, true));
      render(st, true); stopped(st); showPc(true);
    } catch (e) { fail(e); }
  }

  async function reset() {
    await pause();
    try {
      const st = await op(() => S.target.reset());
      S.shown = null;
      render(st, true); showPc(true);
      setStatus("Reset: at 0x000");
    } catch (e) { fail(e); }
  }

  $("load").onclick = load;
  $("run").onclick = run;
  $("step").onclick = step;
  $("reset").onclick = reset;
  document.addEventListener("keydown", (e) => {
    if (e.key === "F5") { e.preventDefault(); if (!$("run").disabled) run(); }
    else if (e.key === "F10") { e.preventDefault(); if (!$("step").disabled) step(); }
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!$("load").disabled) load(); }
  });

  // ---------------------------------------------------------------- the board
  // which MicroCPU: the simulator's is the user's choice, a board's is what it carries
  function setVariant(v, fromBoard) {
    S.variant = v === "sky" ? "sky" : "gf";
    sim.variant = S.variant;
    $("chip").value = S.variant;
    $("chip").disabled = !!fromBoard;
    if (!fromBoard) { try { localStorage.setItem(STORE_CHIP, S.variant); } catch (e) { /* private window */ } }
    S.loaded = null; S.loadedText = null;
    assembleNow();
  }

  function setTarget(t, label) {
    S.target = t;
    $("targetName").textContent = label;
    $("target").classList.toggle("board", t !== sim);
    S.loaded = null; S.loadedText = null; S.shown = null;
  }

  async function disconnect(lost) {
    await pause();
    const { reader, writer, port, board } = S;
    if (!port) return;
    S.board = null; S.port = S.reader = S.writer = null;
    if (!lost && board) await board.close();
    try { if (reader) await reader.cancel(); } catch (e) { /* gone */ }
    try { if (writer) writer.releaseLock(); } catch (e) { /* gone */ }
    try { await port.close(); } catch (e) { /* gone */ }
    setTarget(sim, "Simulator");
    let chip = "gf";
    try { chip = localStorage.getItem(STORE_CHIP) || "gf"; } catch (e) { /* private window */ }
    setVariant(chip, false);
    log(lost ? "The board is gone: back to the simulator" : "Disconnected: back to the simulator");
    setStatus("Not loaded");
    render(await sim.state(), true);
    showPc();
    updateButtons();
  }

  async function connect() {
    if (S.board) { await disconnect(false); return; }
    let port;
    try { port = await navigator.serial.requestPort({ filters: [{ usbVendorId: 0x2e8a }] }); } catch (e) { return; }
    await pause();
    S.busy = true; updateButtons();
    setStatus("Connecting", "run");
    try {
      await port.open({ baudRate: 115200 });
      S.port = port;
      S.writer = port.writable.getWriter();
      S.reader = port.readable.getReader();
      const writer = S.writer, reader = S.reader;
      const board = new MCBoard.Board({ write: (b) => writer.write(b) }, log);
      (async () => {
        try {
          for (;;) { const { value, done } = await reader.read(); if (done) break; if (value) board.feed(value); }
        } catch (e) { if (S.board === board) disconnect(true); }
      })();
      const raw = atob(MC_BITSTREAM.b64), bytes = new Uint8Array(raw.length);
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
      const up = $("upload");
      const info = await board.connect({
        bitstream: { bytes, crc: MCBoard.crc32(bytes) },
        confirm: async (text) => window.confirm(text),
        progress: (sent, total) => { up.hidden = false; up.value = sent / total; },
      });
      up.hidden = true;
      S.board = board;
      setTarget(board, info.fpga ? "FPGA board · MicroCPU" : "Chip " + info.run + " · MicroCPU");
      setVariant(board.variant, true);
      if (board.variant === "sky") log("This MicroCPU is the sky130 one: it has no INCP and DECP");
      log("MicroCPU is running" + (info.fpga ? " in the FPGA" : " on the chip (shuttle " + info.run + ")") + ", clocked at " + info.clock / 1000 + " kHz while a word is given", "ok");
      render(board.last, true);
      setStatus("Connected: not loaded");
      S.busy = false;
      if (S.asm && !S.asm.errors.length) await load();
    } catch (e) {
      $("upload").hidden = true;
      log("Connecting failed: " + e.message, "err");
      S.busy = false;
      S.board = null;
      const { reader, writer } = S;
      S.reader = S.writer = S.port = null;
      try { if (reader) await reader.cancel(); } catch (x) { /* gone */ }
      try { if (writer) writer.releaseLock(); } catch (x) { /* gone */ }
      try { await port.close(); } catch (x) { /* gone */ }
      setStatus("Not connected", "halt");
    }
    S.busy = false;
    updateButtons();
  }
  $("connect").onclick = connect;
  if ("serial" in navigator) {
    navigator.serial.addEventListener("disconnect", (ev) => { if (S.port && ev.target === S.port) disconnect(true); });
  }

  // ---------------------------------------------------------------- files and examples
  for (const ex of MC_EXAMPLES) {
    const o = document.createElement("option");
    o.value = ex.file; o.textContent = ex.file + " — " + ex.title.slice(0, 60);
    $("examples").appendChild(o);
  }
  let fileName = "program.asm";
  async function setSource(text, name) {
    await pause();
    fileName = name;
    editor.setValue(text);
    assembleNow();
  }
  $("examples").onchange = (e) => {
    const ex = MC_EXAMPLES.find((x) => x.file === e.target.value);
    e.target.value = "";
    if (!ex) return;
    if (editor.getValue().trim() && !MC_EXAMPLES.some((x) => x.text === editor.getValue()) && !window.confirm("Replace the program in the editor with " + ex.file + "?")) return;
    setSource(ex.text, ex.file);
  };
  $("open").onclick = () => $("file").click();
  $("file").onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (f) setSource(await f.text(), f.name);
  };
  $("save").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([editor.getValue()], { type: "text/plain" }));
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // ---------------------------------------------------------------- start
  let text = null;
  try { text = localStorage.getItem(STORE); } catch (e) { /* private window */ }
  if (text && text.trim()) editor.setValue(text); else { fileName = MC_EXAMPLES[0].file; editor.setValue(MC_EXAMPLES[0].text); }
  let chip = "gf";
  try { chip = localStorage.getItem(STORE_CHIP) || "gf"; } catch (e) { /* private window */ }
  $("chip").onchange = (e) => { if (!S.board) pause().then(() => setVariant(e.target.value, false)); };
  setVariant(chip, false);            // (assembles)
  sim.state().then((st) => render(st, true));
  log("Simulator ready. Load runs the program here; Connect board runs it on a Tiny Tapeout demo board.");
  updateButtons();

  window.MCApp = { S, editor, load, run, step, reset, pressKey };       // for tests and the console
})();
