// SPDX-License-Identifier: Apache-2.0
// editor.js - the source editor: a textarea over a highlighted copy of its
// text, and a gutter with a breakpoint mark, the line number, and the address
// and word(s) the line assembled to.  Global MCEditor.
(function (root) {
  "use strict";

  const LINE = 20;                        // px, the same in the CSS (--line)
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const FLOW = new Set(["BR", "BZ", "BNZ", "BC", "JMP", "JZ", "JNZ", "JC", "JNC", "CALL", "RET", "JPX", "HALT"]);
  const HOST = new Set(["IN", "OUT", "LDM", "STM", "STN"]);
  const TOKEN = /(\w+:|^\s*\w+(?=\s*=))|(\.\w+)|\b(lo|mid|hi)(?=\()|\b(R[0-3])\b|\b(0x[0-9a-f]+|0b[01]+|\d+)\b|([A-Za-z_]\w*)/gi;

  function highlight(line, mnemonics) {
    const k = line.indexOf(";");
    const code = k < 0 ? line : line.slice(0, k), comment = k < 0 ? "" : line.slice(k);
    let out = "", last = 0, m;
    TOKEN.lastIndex = 0;
    while ((m = TOKEN.exec(code))) {
      out += esc(code.slice(last, m.index));
      last = m.index + m[0].length;
      const t = esc(m[0]);
      if (m[1]) out += '<span class="t-label">' + t + "</span>";
      else if (m[2]) out += '<span class="t-dir">' + t + "</span>";
      else if (m[3]) out += '<span class="t-fn">' + t + "</span>";
      else if (m[4]) out += '<span class="t-reg">' + t + "</span>";
      else if (m[5]) out += '<span class="t-num">' + t + "</span>";
      else {
        const u = m[0].toUpperCase();
        if (mnemonics.has(u)) out += '<span class="' + (FLOW.has(u) ? "t-flow" : HOST.has(u) ? "t-host" : "t-op") + '">' + t + "</span>";
        else out += '<span class="t-ref">' + t + "</span>";
      }
    }
    out += esc(code.slice(last));
    if (comment) out += '<span class="t-com">' + esc(comment) + "</span>";
    return out || " ";
  }

  class Editor {
    // el: an empty element.  opts: { mnemonics: [..], onChange(text), onBreakpoints(lines) }
    constructor(el, opts) {
      this.opts = opts;
      this.mn = new Set(opts.mnemonics);
      this.bps = new Set();               // line numbers, from 0
      this.rows = {};                     // line -> { addr, words }
      this.errors = {};                   // line -> message
      this.pcLine = -1;
      el.classList.add("ed");
      el.innerHTML = '<div class="ed-gutter"></div><div class="ed-code"><pre class="ed-hl" aria-hidden="true"></pre>' +
        '<textarea class="ed-text" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off" wrap="off" aria-label="Assembly source"></textarea></div>';
      this.gutter = el.querySelector(".ed-gutter");
      this.hl = el.querySelector(".ed-hl");
      this.ta = el.querySelector(".ed-text");
      this.count = 1;
      this.ta.addEventListener("input", () => this._edited());
      this.ta.addEventListener("scroll", () => this._scroll());
      this.ta.addEventListener("keydown", (e) => this._key(e));
      this.gutter.addEventListener("mousedown", (e) => {
        const row = e.target.closest(".ed-g");
        if (!row) return;
        e.preventDefault();
        this.toggleBreakpoint(Number(row.dataset.line));
      });
      this.gutter.addEventListener("wheel", (e) => { this.ta.scrollTop += e.deltaY; }, { passive: true });
      this._render();
    }

    getValue() { return this.ta.value; }

    setValue(text) {
      this.ta.value = text;
      this.bps.clear(); this.rows = {}; this.errors = {}; this.pcLine = -1;
      this.count = text.split("\n").length;
      this.ta.scrollTop = 0; this.ta.scrollLeft = 0;
      this._render();
      this.opts.onBreakpoints([]);
      this.opts.onChange(text);
    }

    _lineOf(pos) { let n = 0; const v = this.ta.value; for (let i = 0; i < pos; i++) if (v.charCodeAt(i) === 10) n++; return n; }

    _edited() {
      const n = this.ta.value.split("\n").length, d = n - this.count;
      if (d && this.bps.size) {           // lines came or went at the caret: the breakpoints below move with their lines
        const at = this._lineOf(this.ta.selectionStart) - Math.max(d, 0);
        const moved = new Set();
        for (const l of this.bps) { if (l <= at) moved.add(l); else if (l + d > at) moved.add(l + d); }
        this.bps = moved;
        this.opts.onBreakpoints(Array.from(this.bps));
      }
      this.count = n;
      this._render();
      this.opts.onChange(this.ta.value);
    }

    _key(e) {
      if (e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        const v = this.ta.value, p = this.ta.selectionStart;
        const col = p - (v.lastIndexOf("\n", p - 1) + 1);
        const pad = " ".repeat(col < 8 ? 8 - col : 4 - (col % 4));
        if (!document.execCommand("insertText", false, pad)) {      // (keeps the undo history where it works)
          this.ta.setRangeText(pad, p, this.ta.selectionEnd, "end");
          this._edited();
        }
      }
    }

    _scroll() {
      this.hl.style.transform = "translate(" + -this.ta.scrollLeft + "px," + -this.ta.scrollTop + "px)";
      this.gutter.scrollTop = this.ta.scrollTop;
    }

    toggleBreakpoint(line) {
      if (this.bps.has(line)) this.bps.delete(line); else this.bps.add(line);
      this._renderGutter();
      this.opts.onBreakpoints(Array.from(this.bps));
    }

    // rows: [{line, addr, words}] of the assembly; errors: [{line, msg}]
    setListing(rows, errors) {
      this.rows = {};
      for (const r of rows) {
        const have = this.rows[r.line];
        if (have) have.more = true; else this.rows[r.line] = { addr: r.addr, words: r.words };
      }
      this.errors = {};
      for (const e of errors) if (!(e.line in this.errors)) this.errors[e.line] = e.msg;
      this._render();
    }

    // the line of the next instruction (-1: none); reveal scrolls it into view
    setPc(line, reveal) {
      if (line === this.pcLine && !reveal) return;
      this.pcLine = line;
      this._render();
      if (reveal && line >= 0) {
        const top = line * LINE, h = this.ta.clientHeight;
        if (top < this.ta.scrollTop + LINE || top > this.ta.scrollTop + h - 2 * LINE) this.ta.scrollTop = Math.max(0, top - h / 3);
      }
    }

    focusLine(line) {
      const lines = this.ta.value.split("\n");
      let pos = 0;
      for (let i = 0; i < line && i < lines.length; i++) pos += lines[i].length + 1;
      this.ta.focus();
      this.ta.setSelectionRange(pos, pos + (lines[line] || "").length);
      this.setPc(this.pcLine);
      const top = line * LINE, h = this.ta.clientHeight;
      if (top < this.ta.scrollTop || top > this.ta.scrollTop + h - LINE) this.ta.scrollTop = Math.max(0, top - h / 3);
    }

    _render() {
      const lines = this.ta.value.split("\n");
      let h = "";
      for (let i = 0; i < lines.length; i++) {
        const cls = (i === this.pcLine ? " pc" : "") + (i in this.errors ? " err" : "") + (this.bps.has(i) ? " bp" : "");
        h += '<div class="ed-l' + cls + '">' + highlight(lines[i], this.mn) + "</div>";
      }
      this.hl.innerHTML = h;
      this._renderGutter(lines.length);
      this._scroll();
    }

    _renderGutter(n) {
      if (n === undefined) n = this.ta.value.split("\n").length;
      const hex = (v, w) => v.toString(16).toUpperCase().padStart(w, "0");
      let g = "";
      for (let i = 0; i < n; i++) {
        const r = this.rows[i];
        const cls = (i === this.pcLine ? " pc" : "") + (i in this.errors ? " err" : "") + (this.bps.has(i) ? " bp" : "") + (this.bps.has(i) && !r ? " nocode" : "");
        const tip = i in this.errors ? ' title="' + esc(this.errors[i]).replace(/"/g, "&quot;") + '"' : "";
        g += '<div class="ed-g' + cls + '" data-line="' + i + '"' + tip + '><span class="ed-bp"></span><span class="ed-n">' + (i + 1) + "</span>" +
          '<span class="ed-a">' + (r ? hex(r.addr, 3) : "") + '</span><span class="ed-w">' +
          (r ? (r.words.length > 1 ? hex(r.words[0], 2) + " " + hex(r.words[1], 3) : hex(r.words[0], 2)) + (r.more ? "…" : "") : "") + "</span></div>";
      }
      this.gutter.innerHTML = g + '<div class="ed-pad"></div>';
    }
  }

  root.MCEditor = { Editor, LINE };
})(typeof self !== "undefined" ? self : this);
