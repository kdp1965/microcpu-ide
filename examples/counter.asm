; A decimal counter on the calculator's display.
;
; The eight digits are memory cells 0x00..0x07, 0x00 the right-most.  Each pass
; adds one to digit 0 and lets the carry ripple in decimal (there is no decimal
; adjust: a digit that reaches 10 is put back to 0 and the next one counts),
; then copies the digits to the display: output port p is digit p.
        LDI 0
        ST  R1          ; {R1, R0} = 0x00
        ST  R0
clear:  STM             ; A stays 0: sixteen cells
        INC R0
        BNZ clear
        LDI 15
        OUT 8           ; no decimal point
        JMP show
        .page
count:  LDI 0
        ST  R0          ; from digit 0
digit:  LDM
        ADI 1
        CPI 10          ; C = 1: the digit reached 10
        BC  wrap
        STM
        BR  show
wrap:   LDI 0
        STM
        INC R0          ; the next digit
        LD  R0
        CPI 8
        BNZ digit       ; past the eighth: 99999999 + 1 = 00000000
show:   JMP put
        .page
put:    LDI 0
        ST  R0
        LDM
        OUT 0
        INC R0
        LDM
        OUT 1
        INC R0
        LDM
        OUT 2
        INC R0
        LDM
        OUT 3
        INC R0
        LDM
        OUT 4
        INC R0
        LDM
        OUT 5
        INC R0
        LDM
        OUT 6
        INC R0
        LDM
        OUT 7
        JMP count
