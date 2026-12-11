#!/usr/bin/env bash
# End-to-end proof check: research a token, anchor the memo on Solana, verify it, then tamper and confirm verification fails.
# Needs a funded devnet key at ANCHOR_KEYPAIR_PATH, plus COINGECKO_API_KEY and ANTHROPIC_API_KEY when researching.
# Usage: scripts/e2e-proof.sh <mint>          research, then anchor
#        scripts/e2e-proof.sh <memo dir>      anchor a memo Rook already wrote (a copy; the original is untouched)
set -uo pipefail
MINT=${1:?usage: e2e-proof.sh <mint>}
ROOK=${ROOK:-"npx tsx src/cli.ts"}
OUT=$(mktemp -d)
step() { printf '\n== %s\n' "$*"; }

if [ -d "$MINT" ]; then
  step "1. copy the memo Rook wrote and anchor it (memo.md + evidence.json -> sha256 -> Memo program -> anchor.json)"
  DIR="$OUT/$(basename "$MINT")"; mkdir -p "$DIR"; cp "$MINT/memo.md" "$MINT/evidence.json" "$DIR/"
  $ROOK anchor "$DIR" || { echo "FAIL: anchor"; exit 1; }
else
  step "1. research $MINT and anchor the memo (memo.md + evidence.json -> sha256 -> Memo program -> anchor.json)"
  $ROOK "$MINT" --anchor --out "$OUT" >/dev/null || { echo "FAIL: research/anchor"; exit 1; }
  DIR=$(ls -d "$OUT"/*/ | head -1); DIR=${DIR%/}
fi
ls "$DIR"; cat "$DIR/anchor.json"

echo "waiting 30s for the transaction to finalize"; sleep 30
step "2. verify the untouched memo (expect VERIFIED)"
$ROOK verify "$DIR" || { echo "FAIL: untouched memo did not verify"; exit 1; }

step "3. edit one character of the memo (expect MISMATCH)"
cp "$DIR/memo.md" "$OUT/memo.orig"
sed -i '0,/[0-9]/s/[0-9]/X/' "$DIR/memo.md"
if $ROOK verify "$DIR"; then echo "FAIL: edited memo still verified"; exit 1; fi
cp "$OUT/memo.orig" "$DIR/memo.md"

step "4. edit the evidence (expect MISMATCH)"
cp "$DIR/evidence.json" "$OUT/ev.orig"
sed -i '0,/[0-9]/s/[0-9]/7/' "$DIR/evidence.json"; cmp -s "$DIR/evidence.json" "$OUT/ev.orig" && sed -i '0,/[0-9]/s/[0-9]/8/' "$DIR/evidence.json"
if $ROOK verify "$DIR"; then echo "FAIL: edited evidence still verified"; exit 1; fi
cp "$OUT/ev.orig" "$DIR/evidence.json"

step "5. point anchor.json at a different signer (expect MISMATCH)"
cp "$DIR/anchor.json" "$OUT/a.orig"
node -e 'const f=process.argv[1],a=JSON.parse(require("fs").readFileSync(f));a.signer="11111111111111111111111111111111";require("fs").writeFileSync(f,JSON.stringify(a))' "$DIR/anchor.json"
if $ROOK verify "$DIR"; then echo "FAIL: wrong signer still verified"; exit 1; fi
cp "$OUT/a.orig" "$DIR/anchor.json"

step "6. restored memo verifies again"
$ROOK verify "$DIR" || { echo "FAIL: restored memo did not verify"; exit 1; }
echo; echo "PASS: end-to-end proof lifecycle ($DIR)"
