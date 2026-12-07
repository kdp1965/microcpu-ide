#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""ref.py CHIP_REPO < request.json > answer.json - the reference answers for test_model.js, from
tools/microcpu.py of the chip's repository."""
import json
import sys

sys.path.insert(0, sys.argv[1] + "/tools")
import microcpu as mc

req = json.load(sys.stdin)
ans = {"asm": [], "fuzz": []}
for text in req["asm"]:
    rom = mc.assemble(text)
    n, m, h = mc.run(rom, limit=2000000)
    try:
        sky = mc.assemble(text, "sky")
    except ValueError:
        sky = "error"
    ans["asm"].append({"rom": rom, "words": n, "pc": m.pc, "a": m.a, "r": m.r, "c": m.c, "z": m.z, "mem": h.mem, "out": h.out, "sky": sky})
for case in req["fuzz"]:
    rom = case["rom"]; inp = case["inp"]
    m = mc.Model(case.get("variant", "gf")); h = mc.Host(rom, lambda p: inp[p])
    m.a = case["a"]; m.r = list(case["r"]); m.c = case["c"]; m.z = case["z"]; h.mem = list(case["mem"])
    for i in range(case["words"]):
        pend = m.pend; ui = h.present(m.pc, pend, m.a, m.port); m.step(ui); h.took(ui, pend, m.a, m.port, m.port2)
    ans["fuzz"].append({"pc": m.pc, "a": m.a, "r": m.r, "c": m.c, "z": m.z, "mem": h.mem, "out": h.out})
json.dump(ans, sys.stdout)
