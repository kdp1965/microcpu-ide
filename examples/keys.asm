; Number entry on the calculator: the digits you type shift in from the right.
; Any other key clears the display.
;
; The keypad: input port 0 is the kind of key that is waiting (0 none, 1 a
; digit, 2 an operator, 3 a command) and port 1 its value; reading port 1
; takes the key.  The display: output port p is digit p (0 the right-most;
; 15 is a blank), port 8 the digit that has the decimal point.
;
; The digits are memory cells 0x00..0x07.  A new digit moves cells 6..0 up by
; one, loading through {R1, R0} and storing through {R3, R2}.
start:  LDI 0
        ST  R1
        ST  R3          ; both pointers in 0x0?
        ST  R0
        LDI 15
        OUT 8           ; no decimal point
blank:  STM             ; sixteen blanks
        INC R0
        BNZ blank
        CALL show
        LDI 0
        OUT 0           ; a 0 on the right, until the first digit
        JMP wait
        .page
wait:   IN  0
        BZ  wait        ; no key yet
        CPI 1
        BZ  digit
        IN  1           ; not a digit: take the key and start again
        JMP start
digit:  LDI 6
        ST  R0          ; from cell 6 ...
        LDI 7
        ST  R2          ; ... to cell 7
        JMP shift
        .page
shift:  LDM
        STN
        DEC R0
        DEC R2
        BNZ shift       ; until cell 0 is in cell 1
        INC R0          ; R0 was 15: cell 0
        IN  1           ; the digit, and the key is taken
        STM
        CALL show
        JMP wait
        .page
show:   LDI 0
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
        RET
