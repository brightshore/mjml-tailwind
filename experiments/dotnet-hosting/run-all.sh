#!/usr/bin/env bash
# Runs every measurement in sequence. Each command is capped at 60 s; the whole script takes about
# ten minutes, so run it in the background. Results go to results/results.jsonl (appended).
# Prerequisites: see README.md (npm install + npm run build at the root, js build, dotnet build).
set -u
cd "$(dirname "$0")"
H=${HARNESS:-dotnet/Harness/bin/Release/net10.0/Harness}
# The 60 s cap needs coreutils' timeout (gtimeout from Homebrew on macOS); without it, run uncapped.
if command -v timeout > /dev/null; then cap=(timeout 60)
elif command -v gtimeout > /dev/null; then cap=(gtimeout 60)
else cap=(); echo "!! no timeout/gtimeout (brew install coreutils): commands run without the 60 s cap"
fi
failed=()
run() { echo "+ $*"; ${cap[@]+"${cap[@]}"} "$H" "$@" || { echo "!! exit $? for: $*"; failed+=("$*"); }; }
nobg() { echo "+ MTW_V8_NOBG=1 $*"; MTW_V8_NOBG=1 ${cap[@]+"${cap[@]}"} "$H" "$@" || { echo "!! exit $? for: MTW_V8_NOBG=1 $*"; failed+=("MTW_V8_NOBG=1 $*"); }; }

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

# Every command runs even after a failure, so one broken host doesn't cost the rest of the numbers;
# the failures are listed here and make the script exit non-zero.
if [ ${#failed[@]} -gt 0 ]; then
  echo "!! ${#failed[@]} command(s) failed:"
  printf '!!   %s\n' "${failed[@]}"
  exit 1
fi
