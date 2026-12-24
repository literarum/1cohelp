#!/bin/sh
# Ядро 8-битной нейросети помощника: novice-bert-int8.c → base64 в js/features/novice/novice-bert-int8.js.
# Нужны clang и wasm-ld (LLVM 16+).
set -e
cd "$(dirname "$0")/.."
OUT=$(mktemp)
clang --target=wasm32 -msimd128 -mbulk-memory -O3 -ffp-contract=off -nostdlib \
    -Wl,--no-entry -Wl,--strip-all -Wl,--initial-memory=65536 \
    -Wl,--stack-first -Wl,-z,stack-size=1024 -o "$OUT" scripts/novice-bert-int8.c
F=js/features/novice/novice-bert-int8.js
node -e '
const fs = require("fs");
const b64 = fs.readFileSync(process.argv[1]).toString("base64");
const src = fs.readFileSync(process.argv[2], "utf8");
fs.writeFileSync(process.argv[2], src.replace(/(const WASM_B64 =\s*)\x27[^\x27]*\x27/, `$1\x27${b64}\x27`));
' "$OUT" "$F"
rm -f "$OUT"
