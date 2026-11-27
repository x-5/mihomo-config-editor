#!/usr/bin/env bash
# Run `mihomo -t` on every exported fixture marked mihomoValid in
# fixtures/manifest.json. Exports are produced by `npm test`
# (tests/roundtrip.test.ts writes them to test-output/).
#
# Usage: MIHOMO_BIN=/path/to/mihomo bash scripts/mihomo-check.sh
set -euo pipefail
cd "$(dirname "$0")/.."

BIN="${MIHOMO_BIN:-mihomo}"
command -v "$BIN" >/dev/null 2>&1 || { echo "mihomo binary not found (set MIHOMO_BIN)"; exit 2; }
[ -d test-output ] || { echo "test-output/ missing: run npm test first"; exit 2; }

echo "Using: $("$BIN" -v | head -1)"
status=0
while IFS= read -r file; do
  work="$(mktemp -d)"
  cp "test-output/$file" "$work/config.yaml"
  if out="$("$BIN" -t -d "$work" -f "$work/config.yaml" 2>&1)" && grep -q "test is successful" <<<"$out"; then
    echo "PASS  $file"
  else
    echo "FAIL  $file"
    echo "$out" | tail -5 | sed 's/^/      /'
    status=1
  fi
done < <(node -e 'const m=require("./fixtures/manifest.json");for(const f of m.fixtures) if(f.mihomoValid) console.log(f.file)')
exit $status
