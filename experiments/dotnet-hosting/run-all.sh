#!/usr/bin/env bash
# Runs every measurement in sequence. Each command is capped at 60 s; the whole script takes about
# ten minutes, so run it in the background. Results go to results/results.jsonl (appended).
# Prerequisites: see README.md (npm install + npm run build at the root, js build, dotnet build).
set -u
cd "$(dirname "$0")"
H=${HARNESS:-dotnet/Harness/bin/Release/net10.0/Harness}
run() { echo "+ $*"; timeout 60 "$H" "$@" || echo "!! exit $? for: $*"; }
nobg() { echo "+ MTW_V8_NOBG=1 $*"; MTW_V8_NOBG=1 timeout 60 "$H" "$@" || echo "!! exit $? for: $*"; }

# Output equality against `node dist/cli.mjs`. ClearScript runs with V8 background work off here:
# verify disposes engines seconds after creating them, which races V8's background wasm compiler.
for h in cli sidecar jering bun bun-native; do run verify $h; done
nobg verify clearscript
nobg verify clearscript --render

for r in "" --render; do
  for h in cli sidecar jering clearscript bun bun-native; do run coldrepeat $h --runs 5 $r; done
  for h in cli sidecar jering clearscript bun bun-native; do run warm $h $r; done
  nobg warm clearscript $r
  for h in cli sidecar sidecar-pool4 jering jering-pool4 clearscript clearscript-pool4 bun bun-pool4 bun-native bun-native-pool4; do
    run parallel $h --callers 8 --seconds 10 $r
  done
  nobg parallel clearscript-pool4 --callers 8 --seconds 10 $r
done
