#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""bridge.py PORT - a serial port as a pipe for test_board.js: stdin goes to the port, the port to stdout."""
import os
import sys
import threading

import serial

port = serial.Serial(sys.argv[1], 115200, timeout=0.02)


def down():
    while True:
        b = os.read(0, 4096)
        if not b:
            os._exit(0)
        port.write(b)


threading.Thread(target=down, daemon=True).start()
while True:
    b = port.read(4096)
    if b:
        os.write(1, b)
