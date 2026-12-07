# MicroCPU IDE

A web page for writing, running and debugging programs for MicroCPU (`tt_um_pettit_microcpu`), a
bit-serial 4-bit CPU in a Tiny Tapeout micro tile: the
[sky130 one](https://github.com/kdp1965/ttsky26e-um-pettit-microcpu) of ttsky26e and the
[gf180mcu one](https://github.com/kdp1965/ttgf26e-um-pettit-microcpu) of ttgf26e. It runs a program in a simulator in the page,
or on the real thing through a Tiny Tapeout demo board over Web Serial (Chrome or Edge on a
computer). Nothing is installed.

- **Editor** with syntax highlighting. The program is assembled as you type: the gutter shows the
  address and the word(s) of every line, and errors are marked on their lines.
- **Load, Run, Pause, Step, Reset**, at full speed or slowed to 2 to 1000 instructions a second.
- **Breakpoints**: click in the gutter. On a board they are kept by the RP2350, which stops before
  giving the chip the instruction.
- **Registers** PC, A, C, Z and R0..R3, the return addresses, and the next instruction.
- **Ext RAM**: the 256 nibbles, with the cells `{R1, R0}` and `{R3, R2}` point at outlined. Select
  a cell and type a hex digit to change it.
- **Ports**: the 15 input ports (type a hex digit) and the 10 output ports.
- **Calculator**: an 8-digit display and a keypad on the ports, to write a calculator for.
- **Chip**: which MicroCPU the program is for. The gf180mcu chip has two instructions the sky130
  chip does not, `INCP` and `DECP` (a register pair, R1:R0 or R3:R2, plus or minus 1 as one 8-bit
  number); everything else is the same, so a program without them runs on both. With sky130
  chosen the assembler marks them as errors. A connected board sets the choice itself: a chip by
  its shuttle, the FPGA breakout as gf180mcu (the bitstream this page sends is that design).

## The board

**Connect board** asks for the serial port of a Tiny Tapeout demo board and then:

1. checks that the board's microcontroller is an RP2350 (a board with an RP2040 is refused with a
   message), and finds out what it carries: the FPGA breakout, or a chip and its shuttle;
2. on the FPGA breakout, uploads the MicroCPU bitstream (`bitstream.js`) if the board does not
   have it, and asks first if it has a different one or is running another design;
3. enables `tt_um_pettit_microcpu` (on the FPGA: programs it) and starts the debug agent, a
   MicroPython program the page sends (it is in `board.js`; nothing is written to the board's
   flash but the bitstream).

A chip that has no `tt_um_pettit_microcpu` (any shuttle before ttsky26e) is refused with a message.
On the FPGA breakout, if a different MicroCPU bitstream is on the board and you keep it, the page
takes it for the sky130 design, without `INCP` and `DECP`.

The agent is the host side of the chip: the program, the memory, the ports and the return
addresses are in the RP2350. A PIO state machine gives each word its four clocks (a 1 MHz clock)
and a compiled loop feeds it, about 100,000 words a second when it runs freely.

The chip shows everything a debugger wants on its pins, so the registers are read, not modelled:
`{R3, R2}` in the second clock of every word, the flags, A and the next PC in the last, `{R1, R0}`
after it. Two things to know:

- The chip's reset clears only the PC. The registers and flags keep their values, on a board
  and in the simulator, so a program sets what it relies on. (After a reset the agent gives the
  chip one branch to the next address, which changes nothing, to read them, and resets again.)
- `{R3, R2}` are on the pins as they were before the instruction, so after one that writes R2 or
  R3 the agent works the new value out from the old one and the instruction.

## The ports the calculator uses

| Port | |
|---|---|
| `OUT 0` .. `OUT 7` | the digits, 0 the right-most: 0..9, 10 `-`, 11 `E`, 12 `r`, 13 `o`, 14 `_`, 15 blank |
| `OUT 8` | the digit that has the decimal point (8..15: none) |
| `OUT 9` | signs: 1 minus, 2 error, 4 memory |
| `IN 0` | the kind of key that is waiting: 0 none, 1 a digit, 2 an operator, 3 a command |
| `IN 1` | its value: the digit; `+ − × ÷` = 1..4; `= C . ± √` = 1..5. Reading it takes the key |

Keys are queued, so none is lost while the program is busy. With the calculator panel focused the
computer's keyboard works too (digits, `+ - * /`, `=` or Enter, `c` or Esc, `.`, `_` for ±, `r` for √).

`examples/calc.asm` is a four-function calculator with a square root on these ports (8 digits, a
floating point, a sign; `node test/test_calc.js` checks it against a model with random keys), `examples/keys.asm`
only number entry, `examples/counter.asm` a decimal counter on the display.

## The assembler

The language of `tools/microcpu.py` in the chip's repository: one instruction a line, `label:`,
`; comment`, `NAME = number` for a constant, numbers in decimal, `0x` or `0b`, `lo(label)` `mid(label)` `hi(label)` for the nibbles
of an address, and `.page` to pad to the next 16-word page (`BR BZ BNZ BC` reach only their own
page; `JMP JZ JNZ JC JNC CALL` take two words and reach everywhere). `INCP R0`, `INCP R2`, `DECP R0`
and `DECP R2` (gf180mcu only) name a pair by its low register. The instruction set is in the
chips' documentation: [gf180mcu](https://github.com/kdp1965/ttgf26e-um-pettit-microcpu/blob/main/docs/info.md),
[sky130](https://github.com/kdp1965/ttsky26e-um-pettit-microcpu/blob/main/docs/info.md).

## Running it locally

`python3 -m http.server 8000 --bind 127.0.0.1`, then `http://127.0.0.1:8000`. The page also works
opened as a file, without the board (Web Serial needs https or localhost).

## Files

| | |
|---|---|
| `index.html`, `app.js`, `editor.js` | the page |
| `asm.js` | the assembler |
| `sim.js` | the simulator: the chip's model and its host |
| `board.js` | the serial link, the MicroPython agent, and the board as a target |
| `bitstream.js` | the FPGA bitstream, made by `mkbitstream.py` from the chip repository's `fpga/build` |
| `examples.js` | `examples/*.asm`, made by `mkexamples.py` |

## Tests

- `node test/test_model.js [CHIP_REPO]`: the assembler and the simulator against
  `tools/microcpu.py` of the gf180mcu chip's repository, which models both chips (the chip's test
  programs, and random ROMs word by word, half of them as each chip).
- `node test/test_board.js PORT [CHIP_REPO]`: `board.js` against a real board, compared with the
  simulator: programs, single steps, breakpoints, memory changes and keys. It reaches the port
  through `test/bridge.py`, which needs pyserial (`PYSERIAL_PYTHON` names a Python that has it).

`asm.js`, `sim.js` and `board.js` load in Node as well as in the browser, which is how they are
tested.
