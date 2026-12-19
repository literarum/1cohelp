;; Ядро прямого прохода novice-bert.js: out[n×O] = x[n×In] · Wᵀ + b (W — [O×In] построчно).
;; WebAssembly SIMD (f32x4), четыре токена на одну строку весов. In кратно 4.
;; Все адреса — в байтах. Собрано в js/features/novice/novice-bert-simd.js
;; (wat2wasm --enable-simd, затем base64).
(module
  (memory (export "memory") 1)
  (func $hsum (param $v v128) (result f32)
    (f32.add
      (f32.add (f32x4.extract_lane 0 (local.get $v)) (f32x4.extract_lane 1 (local.get $v)))
      (f32.add (f32x4.extract_lane 2 (local.get $v)) (f32x4.extract_lane 3 (local.get $v)))))
  (func (export "linear")
    (param $x i32) (param $n i32) (param $in i32) (param $w i32) (param $b i32)
    (param $o i32) (param $out i32)
    (local $t i32) (local $j i32) (local $i i32)
    (local $rowb i32) (local $xb i32) (local $wb i32) (local $ob i32)
    (local $a0 v128) (local $a1 v128) (local $a2 v128) (local $a3 v128) (local $wv v128)
    (local $bias f32)
    (local.set $rowb (i32.shl (local.get $in) (i32.const 2)))
    (local.set $t (i32.const 0))
    ;; по четыре токена
    (block $done4
      (loop $tl
        (br_if $done4 (i32.gt_s (i32.add (local.get $t) (i32.const 4)) (local.get $n)))
        (local.set $xb (i32.add (local.get $x) (i32.mul (local.get $t) (local.get $rowb))))
        (local.set $j (i32.const 0))
        (block $oj (loop $ol
          (br_if $oj (i32.ge_s (local.get $j) (local.get $o)))
          (local.set $wb (i32.add (local.get $w) (i32.mul (local.get $j) (local.get $rowb))))
          (local.set $a0 (v128.const i32x4 0 0 0 0))
          (local.set $a1 (v128.const i32x4 0 0 0 0))
          (local.set $a2 (v128.const i32x4 0 0 0 0))
          (local.set $a3 (v128.const i32x4 0 0 0 0))
          (local.set $i (i32.const 0))
          (block $ib (loop $il
            (br_if $ib (i32.ge_s (local.get $i) (local.get $rowb)))
            (local.set $wv (v128.load (i32.add (local.get $wb) (local.get $i))))
            (local.set $a0 (f32x4.add (local.get $a0) (f32x4.mul (local.get $wv)
              (v128.load (i32.add (local.get $xb) (local.get $i))))))
            (local.set $a1 (f32x4.add (local.get $a1) (f32x4.mul (local.get $wv)
              (v128.load (i32.add (i32.add (local.get $xb) (local.get $rowb)) (local.get $i))))))
            (local.set $a2 (f32x4.add (local.get $a2) (f32x4.mul (local.get $wv)
              (v128.load (i32.add (i32.add (local.get $xb) (i32.shl (local.get $rowb) (i32.const 1))) (local.get $i))))))
            (local.set $a3 (f32x4.add (local.get $a3) (f32x4.mul (local.get $wv)
              (v128.load (i32.add (i32.add (local.get $xb) (i32.mul (local.get $rowb) (i32.const 3))) (local.get $i))))))
            (local.set $i (i32.add (local.get $i) (i32.const 16)))
            (br $il)))
          (local.set $bias (f32.load (i32.add (local.get $b) (i32.shl (local.get $j) (i32.const 2)))))
          ;; out[(t+k)*O + j]
          (local.set $ob (i32.add (local.get $out)
            (i32.shl (i32.add (i32.mul (local.get $t) (local.get $o)) (local.get $j)) (i32.const 2))))
          (f32.store (local.get $ob) (f32.add (call $hsum (local.get $a0)) (local.get $bias)))
          (local.set $ob (i32.add (local.get $ob) (i32.shl (local.get $o) (i32.const 2))))
          (f32.store (local.get $ob) (f32.add (call $hsum (local.get $a1)) (local.get $bias)))
          (local.set $ob (i32.add (local.get $ob) (i32.shl (local.get $o) (i32.const 2))))
          (f32.store (local.get $ob) (f32.add (call $hsum (local.get $a2)) (local.get $bias)))
          (local.set $ob (i32.add (local.get $ob) (i32.shl (local.get $o) (i32.const 2))))
          (f32.store (local.get $ob) (f32.add (call $hsum (local.get $a3)) (local.get $bias)))
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br $ol)))
        (local.set $t (i32.add (local.get $t) (i32.const 4)))
        (br $tl)))
    ;; оставшиеся токены по одному
    (block $done1
      (loop $tl1
        (br_if $done1 (i32.ge_s (local.get $t) (local.get $n)))
        (local.set $xb (i32.add (local.get $x) (i32.mul (local.get $t) (local.get $rowb))))
        (local.set $j (i32.const 0))
        (block $oj1 (loop $ol1
          (br_if $oj1 (i32.ge_s (local.get $j) (local.get $o)))
          (local.set $wb (i32.add (local.get $w) (i32.mul (local.get $j) (local.get $rowb))))
          (local.set $a0 (v128.const i32x4 0 0 0 0))
          (local.set $i (i32.const 0))
          (block $ib1 (loop $il1
            (br_if $ib1 (i32.ge_s (local.get $i) (local.get $rowb)))
            (local.set $a0 (f32x4.add (local.get $a0) (f32x4.mul
              (v128.load (i32.add (local.get $wb) (local.get $i)))
              (v128.load (i32.add (local.get $xb) (local.get $i))))))
            (local.set $i (i32.add (local.get $i) (i32.const 16)))
            (br $il1)))
          (f32.store
            (i32.add (local.get $out)
              (i32.shl (i32.add (i32.mul (local.get $t) (local.get $o)) (local.get $j)) (i32.const 2)))
            (f32.add (call $hsum (local.get $a0))
              (f32.load (i32.add (local.get $b) (i32.shl (local.get $j) (i32.const 2))))))
          (local.set $j (i32.add (local.get $j) (i32.const 1)))
          (br $ol1)))
        (local.set $t (i32.add (local.get $t) (i32.const 1)))
        (br $tl1)))))
