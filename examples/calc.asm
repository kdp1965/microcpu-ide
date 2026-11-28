; A four-function calculator with a square root: 8 digits, a floating point, a sign.
;
; Keys: digits, . and +/- enter a number; + - x / chain (2 + 3 x 4 = is 20);
; = gives the result; the square root key works on the number displayed; C
; clears.  A result that does not fit in 8 digits, a division
; by zero and the root of a negative number show Error until the next key.  Results are cut to 8
; digits, not rounded.
;
; A number is 8 decimal digits, one in a memory cell (cell 0 the lowest), the
; count of them that are after the point, and a sign.  The numbers have a page
; of 16 cells each, so the upper 8 are room for a carry and for a product:
;
;   page 0  ACC   the left operand, kept when an operator key is pressed
;   page 1  ENT   the number being entered, and the result: what is displayed
;   page 2  W     the working number: W = W + ENT and W = W - ENT are all the
;                 arithmetic there is
;   page 3  Q     the quotient of a division, the root
;   page 4  BUF   the digits as displayed (leading zeros blanked); the number a
;                 root is taken of
;   page 5  the variables below
;
; All four registers are pointers ({R1, R0} to load and store, {R3, R2} to
; store), so a loop counts with the pointer itself or in a variable, and R2
; holds a value only where nothing stores through it.

ACC  = 0
ENT  = 1
W    = 2
Q    = 3
BUF  = 4
VARS = 5

EE   = 0        ; ENT: digits after the point
SE   = 1        ;      sign (1 = minus)
EA   = 2        ; ACC: digits after the point
SA   = 3        ;      sign
OP   = 4        ; the operator waiting: 0 none, 1 + 2 - 3 x 4 /
NEW  = 5        ; 1: the next digit starts a new number.  2: the same, after a root:
                ;    the number displayed is still an operand
DP   = 6        ; 1: the point has been typed
EW   = 7        ; W: digits after the point
SW   = 8        ;    sign
I    = 9        ; a digit index
CNT  = 10       ; a count
KEY  = 11       ; the key: its value
KIND = 12       ;          its kind
SB   = 13       ; the sign of the right operand of an addition
ERR  = 14       ; 1: Error is displayed

; ------------------------------------------------------------------ keys
start:  LDI ACC
        CALL clr
        LDI ENT
        CALL clr
        LDI VARS
        CALL clr
        LDI NEW
        CALL vp
        LDI 1
        STM
        CALL show

wait:   IN  0
        JZ  wait
        ST  R2          ; the kind of key
        IN  1           ; its value: the key is taken
        ST  R3
        LDI KIND
        CALL vp
        LD  R2
        STM
        LDI KEY
        CALL vp
        LD  R3
        STM
        LDI ERR
        CALL getv
        JNZ start       ; any key after an error clears
        LDI KIND
        CALL getv
        CPI 1
        JZ  digit
        CPI 2
        JZ  oper
        LDI KEY         ; a command
        CALL getv
        CPI 1
        JZ  equals
        CPI 2
        JZ  start       ; C
        CPI 3
        JZ  point
        CPI 4
        JZ  sign
        JMP root

digit:  LDI NEW
        CALL getv
        JZ  dg1
        CALL fresh
dg1:    LDI ENT
        ST  R1
        LDI 7
        ST  R0
        LDM
        JNZ wait        ; eight digits already
        LDI DP
        CALL getv
        JZ  dg2
        LDI EE
        CALL getv
        CPI 7
        JZ  wait        ; seven digits after the point already
        ADI 1
        STM             ; one more digit after the point
dg2:    LDI ENT
        ST  R1
        CALL shl        ; ENT = ENT x 10 ...
        LDI KEY
        CALL getv
        ST  R2
        LDI ENT
        ST  R1
        LDI 0
        ST  R0
        LD  R2
        STM             ; ... + the digit
        CALL show
        JMP wait

point:  LDI NEW
        CALL getv
        JZ  pt1
        CALL fresh
pt1:    LDI DP
        CALL vp
        LDI 1
        STM
        CALL show
        JMP wait

sign:   CALL ezero
        JZ  wait        ; no -0
        LDI SE
        CALL getv
        XRI 1
        STM
        CALL show
        JMP wait

oper:   LDI OP
        CALL getv
        JZ  op1         ; nothing waiting
        LDI NEW
        CALL getv
        CPI 1
        JZ  op1         ; no right operand yet: the operator is replaced
        CALL compute
op1:    LDI ENT         ; ACC = ENT
        ST  R1
        LDI ACC
        ST  R3
        CALL copy
        LDI EE
        CALL getv
        ST  R2
        LDI EA
        CALL putv
        LDI SE
        CALL getv
        ST  R2
        LDI SA
        CALL putv
        LDI KEY
        CALL getv
        ST  R2
        LDI OP
        CALL putv
        LDI NEW
        CALL vp
        LDI 1
        STM
        CALL show
        JMP wait

equals: LDI OP
        CALL getv
        JZ  wait
        CALL compute
        LDI OP
        CALL vp
        LDI 0
        STM
        LDI NEW
        CALL vp
        LDI 1
        STM
        CALL show
        JMP wait

root:   CALL sqrt
        LDI NEW
        CALL vp
        LDI 2
        STM
        CALL show
        JMP wait

; a new number: ENT = 0
fresh:  LDI ENT
        CALL clr
        LDI EE
        CALL vp
        LDI 0
        STM
        LDI SE
        CALL vp
        LDI 0
        STM
        LDI DP
        CALL vp
        LDI 0
        STM
        LDI NEW
        CALL vp
        LDI 0
        STM
        RET

error:  LDI ERR
        CALL vp
        LDI 1
        STM
        LDI 12          ; r
        OUT 0
        OUT 2
        OUT 3
        LDI 13          ; o
        OUT 1
        LDI 11          ; E
        OUT 4
        LDI 15          ; blank, and no point
        OUT 5
        OUT 6
        OUT 7
        OUT 8
        LDI 2
        OUT 9           ; the error sign
        JMP wait

; ------------------------------------------------------------------ ENT = ACC (operator) ENT
compute:
        LDI OP
        CALL getv
        CPI 3
        JZ  mul
        CPI 4
        JZ  div

; + and -: the same number of digits after the point in both, then add or
; subtract the digits.  A number gets a digit after the point by a shift up;
; if it is full the other one loses its last digit.
        SHR             ; 0 for +, 1 for -
        ST  R2
        LDI SE
        CALL getv
        XOR R2
        ST  R2
        LDI SB          ; the sign of the right operand as it is added
        CALL putv
align:  LDI EA
        CALL getv
        ST  R2
        LDI EE
        CALL getv
        CMP R2
        JZ  alined
        JC  accup       ; ENT has more digits after the point
        LDI ENT
        ST  R1
        LDI 7
        ST  R0
        LDM
        JNZ accdn
        CALL shl
        LDI EE
        CALL getv
        ADI 1
        STM
        JMP align
accdn:  LDI ACC
        ST  R1
        CALL shr
        LDI EA
        CALL getv
        ADI 15
        STM
        JMP align
accup:  LDI ACC
        ST  R1
        LDI 7
        ST  R0
        LDM
        JNZ entdn
        CALL shl
        LDI EA
        CALL getv
        ADI 1
        STM
        JMP align
entdn:  LDI ENT
        ST  R1
        CALL shr
        LDI EE
        CALL getv
        ADI 15
        STM
        JMP align
alined: LDI ACC         ; W = ACC
        ST  R1
        LDI W
        ST  R3
        CALL copy
        LDI EA
        CALL getv
        ST  R2
        LDI EW
        CALL putv
        LDI SA
        CALL getv
        ST  R2
        LDI SW
        CALL putv
        LDI SB
        CALL getv
        XOR R2
        JNZ differ
        CALL addw       ; the same sign: the digits add
        JMP norm
differ: CALL subw
        JC  norm        ; ACC was the larger
        CALL negw       ; it was not: W is 10^16 too high.  Its negative, and the other sign
        LDI SW
        CALL getv
        XRI 1
        STM
        JMP norm

; x: for each digit of ACC from the top, W = W x 10, then W = W + ENT that many times
mul:    LDI W
        CALL clr
        LDI I
        CALL vp
        LDI 7
        STM
mu1:    LDI W
        ST  R1
        CALL shl
        LDI I
        CALL getv
        ST  R0
        LDI ACC
        ST  R1
        LDM
        ST  R2
        LDI CNT
        CALL putv
mu2:    LDI CNT
        CALL getv
        JZ  mu3
        ADI 15
        STM
        CALL addw
        JMP mu2
mu3:    LDI I
        CALL getv
        JZ  mu4
        ADI 15
        STM
        JMP mu1
mu4:    LDI EA
        CALL getv
        ST  R2
        LDI EE
        CALL getv
        ADD R2
        ST  R2
        LDI EW          ; the digits after the point add up
        CALL putv
        JMP signs

; /: long division.  W is the remainder: for each digit of ACC from the top,
; W = W x 10 + the digit, and ENT is taken from it as often as it goes: that
; count is the next digit of Q.  A zero more for every digit ENT has after the
; point, and then more digits after the point while Q has room for them.
div:    CALL ezero
        JZ  error
        LDI W
        CALL clr
        LDI Q
        CALL clr
        LDI I
        CALL vp
        LDI 7
        STM
dv1:    CALL dshift
        LDI I
        CALL getv
        ST  R0
        LDI ACC
        ST  R1
        LDM
        ST  R2
        LDI W
        ST  R1
        LDI 0
        ST  R0
        LD  R2
        STM
        CALL dsub
        LDI I
        CALL getv
        JZ  dv2
        ADI 15
        STM
        JMP dv1
dv2:    LDI EE
        CALL getv
        ST  R2
        LDI CNT
        CALL putv
dv3:    LDI CNT
        CALL getv
        JZ  dv4
        ADI 15
        STM
        CALL dshift
        CALL dsub
        JMP dv3
dv4:    LDI EA
        CALL getv
        ST  R2
        LDI EW
        CALL putv
dv5:    LDI Q
        ST  R1
        LDI 7
        ST  R0
        CALL zscan
        JNZ dv6         ; eight digits or more
        LDI EW
        CALL getv
        CPI 7
        JC  dv6         ; seven after the point
        ADI 1
        STM
        CALL dshift
        CALL dsub
        JMP dv5
dv6:    LDI Q           ; W = Q
        ST  R1
        LDI W
        ST  R3
        CALL copy

        JMP signs

; The square root, a digit at a time: the way it is done on paper, with only
; subtractions.  The number is N = the digits x 10^7 or 10^8 (16 digits, and an
; even count of them after the point), taken two digits at a time from the top
; into the remainder W.  From W the odd numbers T, T + 2, T + 4 ... are taken
; as often as they go: that count is the next digit of the root Q.  Then
; T = (T - 1) x 10 + 1 for the next two digits.  T is in ENT, N in BUF.  When
; N is used up and the root has fewer than 8 digits, N goes on with zeros.
sqrt:   LDI SE
        CALL getv
        JNZ error       ; of a negative number
        LDI EE
        CALL getv
        SHR
        ADI 4
        ST  R2
        LDI EW          ; the root's digits after the point: half of N's
        CALL putv
        LDI ENT
        ST  R1
        LDI BUF
        ST  R3
        CALL copy
        LDI EE
        CALL getv
        ANI 1
        XRI 1
        ADI 7
        ST  R2
        LDI CNT         ; N = the digits x 10^8, or 10^7 to make the count even
        CALL putv
sq0:    LDI CNT
        CALL getv
        JZ  sq1
        ADI 15
        STM
        LDI BUF
        ST  R1
        CALL shl
        JMP sq0
sq1:    LDI W
        CALL clr
        LDI Q
        CALL clr
        LDI ENT
        CALL clr
        LDI 1
        STM             ; T = 1 (clr leaves the pointer at cell 0)
        LDI I
        CALL vp
        LDI 15
        STM
sq2:    CALL feed
        CALL feed
        CALL rdigit
        LDI I
        CALL getv
        CPI 15
        JNZ sq2         ; I is back at 15 after the eighth pair
sq3:    LDI Q           ; more digits after the point while the root has room: N goes on with zeros
        ST  R1
        LDI 7
        ST  R0
        CALL zscan
        JNZ sq4         ; eight digits
        LDI EW
        CALL getv
        CPI 7
        JC  sq4         ; seven after the point
        ADI 1
        STM
        LDI W
        ST  R1
        CALL shl
        CALL shl
        CALL rdigit
        JMP sq3
sq4:    LDI Q
        ST  R1
        LDI W
        ST  R3
        CALL copy
        LDI 0
        ST  R2
        LDI SW
        CALL putv
        JMP norm

; rdigit: the next digit of the root, from the two digits just put into W
rdigit: LDI Q
        ST  R1
        CALL shl
rd1:    CALL subw
        JNC rd2
        LDI Q
        ST  R1
        LDI 0
        ST  R0
        LDM
        ADI 1
        STM
        CALL inc2
        JMP rd1
rd2:    CALL addw       ; once too often: put it back
        LDI ENT
        ST  R1
        LDI 0
        ST  R0
        LDM
        ADI 15
        STM             ; T - 1: T is odd
        CALL shl
        LDI 1
        STM             ; x 10 + 1 (shl leaves the pointer at cell 0)
        RET

; feed: W = W x 10 + the digit I of N, and I one down
feed:   LDI W
        ST  R1
        CALL shl
        LDI I
        CALL getv
        ST  R2
        ADI 15
        STM
        LD  R2
        ST  R0
        LDI BUF
        ST  R1
        LDM
        ST  R2
        LDI W
        ST  R1
        LDI 0
        ST  R0
        LD  R2
        STM
        RET

; inc2: T = T + 2
inc2:   LDI ENT
        ST  R1
        LDI 0
        ST  R0
        LDM
        ADI 2
in1:    CPI 10
        JNC in2
        ADI 6           ; 10 less, and one more in the next digit
        STM
        INC R0
        LDM
        ADI 1
        JMP in1
in2:    STM
        RET

signs:  LDI SA          ; x and /: the signs
        CALL getv
        ST  R2
        LDI SE
        CALL getv
        XOR R2
        ST  R2
        LDI SW
        CALL putv

; W to ENT: digits after the point are dropped until it fits in 8 digits (if
; there are none to drop it is an error), then the zeros at the end
norm:   CALL wbig
        JNZ nm1
        LDI EW
        CALL getv
        CPI 8
        JNC nm2
nm1:    LDI EW
        CALL getv
        JZ  error
        ADI 15
        STM
        LDI W
        ST  R1
        CALL shr
        JMP norm
nm2:    LDI EW
        CALL getv
        JZ  nm3
        LDI W
        ST  R1
        LDI 0
        ST  R0
        LDM
        JNZ nm3
        CALL shr
        LDI EW
        CALL getv
        ADI 15
        STM
        JMP nm2
nm3:    LDI W
        ST  R1
        LDI ENT
        ST  R3
        CALL copy
        LDI EW
        CALL getv
        ST  R2
        LDI EE
        CALL putv
        LDI SW
        CALL getv
        ST  R2
        LDI SE
        CALL putv
        CALL ezero
        JNZ nm4
        LDI SE          ; no -0
        CALL vp
        LDI 0
        STM
nm4:    RET

; ------------------------------------------------------------------ the display
show:   LDI ENT
        ST  R1
        LDI BUF
        ST  R3
        CALL copy
        LDI EE
        CALL getv
        ST  R2          ; the digit with the point: zeros above it are blanked
        LDI BUF
        ST  R1
        LDI 7
        ST  R0
sh1:    LD  R0
        XOR R2
        JZ  sh2
        LDM
        JNZ sh2
        LDI 15
        STM
        DEC R0
        JMP sh1
sh2:    LDI 0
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
        LD  R2
        OUT 8
        LDI SE
        CALL getv
        OUT 9
        RET

; ------------------------------------------------------------------ the variables
; vp: {R1, R0} = the variable A.  getv: and A = its value (Z if 0).
; putv: the variable A = R2.
vp:     ST  R0
        LDI VARS
        ST  R1
        RET
getv:   ST  R0
        LDI VARS
        ST  R1
        LDM
        RET
putv:   ST  R0
        LDI VARS
        ST  R1
        LD  R2
        STM
        RET

; ------------------------------------------------------------------ whole pages
; clr: page A = 0
clr:    ST  R1
        LDI 0
        ST  R0
clr1:   STM
        INC R0
        JNZ clr1
        RET

; copy: page R3 = page R1
copy:   LDI 0
        ST  R0
        ST  R2
cp1:    LDM
        STN
        INC R2
        INC R0
        JNZ cp1
        RET

; shl: page R1 x 10: every digit one cell up, a 0 at the bottom
shl:    LD  R1
        ST  R3
        LDI 14
        ST  R0
        LDI 15
        ST  R2
sl1:    LDM
        STN
        DEC R0
        DEC R2
        JNZ sl1         ; until cell 0 is in cell 1
        INC R0          ; R0 was 15
        LDI 0
        STM
        RET

; shr: page R1 / 10: every digit one cell down, a 0 at the top
shr:    LD  R1
        ST  R3
        LDI 1
        ST  R0
        LDI 0
        ST  R2
sr1:    LDM
        STN
        INC R2
        INC R0
        JNZ sr1         ; until cell 15 is in cell 14
        LDI 0
        STN
        RET

; ezero: Z if ENT is 0.  wbig: Z unless W has more than 8 digits.
; zscan: Z if the page R1 is 0 from cell R0 up.
ezero:  LDI ENT
        ST  R1
        LDI 0
        ST  R0
        JMP zscan
wbig:   LDI W
        ST  R1
        LDI 8
        ST  R0
zscan:  LDM
        JNZ zs1
        INC R0
        JNZ zscan
zs1:    RET

; ------------------------------------------------------------------ the arithmetic
; addw: W = W + ENT, 16 digits.  The carry goes from digit to digit in C, which
; loading, storing and counting leave alone.
addw:   LDI 0
        ST  R0
        ADI 0           ; C = 0
aw1:    LDI ENT
        ST  R1
        LDM
        ST  R2
        LDI W
        ST  R1
        LDM
        ADC R2          ; in binary
        JC  aw3         ; 16 or more
        CPI 10
        JC  aw4         ; 10..15
aw2:    STM             ; (C = 0)
        INC R0
        JNZ aw1
        RET
aw3:    ADI 6
        CPI 0           ; C = 1
        JMP aw2
aw4:    ADI 6           ; and C = 1
        JMP aw2

; subw: W = W - ENT.  C is "no borrow"; at the end C = 0 says ENT was the larger
; and W is 10^16 too high.
subw:   LDI 0
        ST  R0
        CPI 0           ; C = 1
sw1:    LDI ENT
        ST  R1
        LDM
        ST  R2
        LDI W
        ST  R1
        LDM
        SBC R2
        JC  sw2
        ADI 10          ; a borrow: the digit is 10 more
        ADI 0           ; and C = 0
sw2:    STM
        INC R0
        JNZ sw1
        RET

; negw: W = 10^16 - W: the zeros at the bottom stay, the first digit that is
; not 0 becomes 10 - digit, the ones above it 9 - digit
negw:   LDI W
        ST  R1
        LDI 0
        ST  R0
ng1:    LDM
        JNZ ng2
        INC R0
        JNZ ng1
        RET
ng2:    XRI 15
        ADI 11
        STM
ng3:    INC R0
        JZ  ng4
        LDM
        XRI 15
        ADI 10
        STM
        JMP ng3
ng4:    RET

; dshift: W and Q x 10.  dsub: W = W - ENT as often as it goes, counting in the
; lowest digit of Q
dshift: LDI W
        ST  R1
        CALL shl
        LDI Q
        ST  R1
        CALL shl
        RET
dsub:   CALL subw
        JNC ds1
        LDI Q
        ST  R1
        LDI 0
        ST  R0
        LDM
        ADI 1
        STM
        JMP dsub
ds1:    CALL addw       ; once too often: put it back
        RET
