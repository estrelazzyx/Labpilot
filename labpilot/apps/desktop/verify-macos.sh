#!/bin/bash
set -euo pipefail
archive=${1:?Provide the local arm64 ZIP}
output=${2:?Provide an existing directory for the screenshots and evidence}
mode=${3:-workspace}
case "$mode" in workspace|baseline|onboarding|unavailable|terminal-baseline|terminal-release|offline-example) ;; *) echo "Unknown desktop verification mode" >&2; exit 1 ;; esac
output=$(cd "$output" && pwd -P)
for name in LabPilot-Research.png LabPilot-Palette.png LabPilot-Narrow.png LabPilot-RunCenter.png LabPilot-Dialogue.png LabPilot-Dialogue-Narrow.png desktop-workspace-verification.json; do test ! -e "$output/$name"; done
state=$(mktemp -d /private/tmp/labpilot-desktop-verify.XXXXXX)
archive_dir=$(mktemp -d /private/tmp/labpilot-desktop-unzip.XXXXXX)
cleanup() {
  touch "$state/quit"
  if [[ -n ${mock_pid:-} ]]; then kill "$mock_pid" 2>/dev/null || true; fi
  if [[ -n ${app_pid:-} ]]; then
    for attempt in $(seq 1 40); do
      if ! kill -0 "$app_pid" 2>/dev/null; then break; fi
      sleep 0.15
    done
  fi
  if [[ -n ${app_pid:-} ]] && kill -0 "$app_pid" 2>/dev/null; then
    printf 'Isolated app still running. State retained in %s\n' "$state" >&2
    return
  fi
  rm -rf -- "$state" "$archive_dir"
}
trap cleanup EXIT
ditto -x -k "$archive" "$archive_dir"
apps=()
for candidate in "$archive_dir/LabPilot.app" "$archive_dir/LabPilot 0.54 Test.app"; do
  if [[ -d "$candidate" && ! -L "$candidate" ]]; then apps+=("$candidate"); fi
done
if [[ ${#apps[@]} -ne 1 ]]; then
  echo "Expected exactly one LabPilot.app or LabPilot 0.54 Test.app at the root of the ZIP." >&2
  exit 1
fi
app="${apps[0]}"
codesign --verify --strict "$app"
bundle_record() {
  local phase=$1
  (cd "$app" && find . -type f -exec shasum -a 256 {} + | LC_ALL=C sort) > "$output/$phase-files.sha256"
  (xattr "$app" | LC_ALL=C sort) > "$output/$phase-bundle-xattrs.txt"
  shasum -a 256 "$archive" > "$output/$phase-archive.sha256"
}
if [[ $mode == offline-example ]]; then bundle_record before; fi
if [[ $mode != workspace ]]; then
  printf '%s\n' "$mode" > "$state/onboarding"
fi
if [[ $mode == baseline || $mode == onboarding || $mode == unavailable ]]; then
  "$app/Contents/Resources/node/bin/node" "$(dirname "$0")/verify-onboarding-provider.mjs" "$state" > "$state/mock.log" 2>&1 &
  mock_pid=$!
  for attempt in $(seq 1 30); do
    if [[ -s "$state/mock-port" ]]; then break; fi
    sleep 0.1
  done
  [[ -s "$state/mock-port" ]]
fi

phases=(first restart)
if [[ $mode == unavailable || $mode == terminal-baseline || $mode == offline-example ]]; then phases=(first); fi
for phase in "${phases[@]}"; do
  rm -f "$state/quit" "$state/LabPilot.png" "$state/Palette.png" "$state/Narrow.png" "$state/RunCenter.png" "$state/Dialogue.png" "$state/DialogueNarrow.png" "$state/"{window-evidence.json,service-evidence.json,window-error.log}
  if [[ $phase == restart ]]; then touch "$state/restart"; fi
  open -n "$app" --args --verify --state-dir "$state"
  # The workspace run covers both projects, eight discussion replies, the review cycle
  # and two streaming scroll checks. Allow the native launch to finish under load.
  checks=215
  if [[ $mode == workspace ]]; then checks=520; fi
  for attempt in $(seq 1 "$checks"); do
    app_pid=$(LC_ALL=C ps -ax -o pid=,command= | LC_ALL=C awk -v app="$app/Contents/MacOS/LabPilot" -v arg="$state"       'index($0, app) && index($0, arg) && $2 !~ /awk/ && !pid { pid=$1 } END { if (pid) print pid }')
    if [[ -n "$app_pid" && -s "$state/window-evidence.json" && -s "$state/service-evidence.json" ]]; then break; fi
    if [[ -s "$state/window-error.log" ]]; then break; fi
    sleep 0.3
  done
  if [[ ! -s "$state/window-evidence.json" || ! -s "$state/service-evidence.json" ]]; then
    printf 'Desktop test failed on %s launch.\n' "$phase" >&2
    [[ ! -f "$state/window-error.log" ]] || cat "$state/window-error.log" >&2
    [[ ! -f "$state/diagnostics.log" ]] || tail -n 20 "$state/diagnostics.log" >&2
    failure=$(mktemp -d "$output/$mode-$phase-failure.XXXXXX")
    for log in window-error.log diagnostics.log Failure.png onboarding-calls.jsonl first.json Onboarding-{open,invalid,reply}.png "$state"/Terminal-*.png "$state"/Team-*.png; do
      log=$(basename "$log")
      if [[ -f "$state/$log" ]]; then cp "$state/$log" "$failure/"; fi
    done
    printf 'First failure evidence preserved at %s\n' "$failure" >&2
    exit 1
  fi
  api_pid=$(plutil -extract api.pid raw "$state/service-evidence.json")
  bridge_pid=$(plutil -extract bridge.pid raw "$state/service-evidence.json")
  supervisor_pid=$(plutil -extract supervisorPid raw "$state/service-evidence.json")
  api_port=$(plutil -extract api.port raw "$state/service-evidence.json")
  bridge_port=$(plutil -extract bridge.port raw "$state/service-evidence.json")
  curl -fsS --max-time 3 "http://127.0.0.1:$api_port/health" >/dev/null
  curl -fsS --max-time 3 "http://127.0.0.1:$bridge_port/bridge/health" >/dev/null
  for port in "$api_port" "$bridge_port"; do
    [[ $(lsof -nP -iTCP:"$port" -sTCP:LISTEN -Fn | sed -n 's/^n//p') == "127.0.0.1:$port" ]]
  done
  rpc_pids=$(pgrep -P "$bridge_pid" || true)
  touch "$state/quit"
  pids=("$app_pid" "$supervisor_pid" "$api_pid" "$bridge_pid")
  for pid in $rpc_pids; do pids+=("$pid"); done
  for attempt in $(seq 1 70); do
    remaining=false
    for pid in "${pids[@]}"; do if kill -0 "$pid" 2>/dev/null; then remaining=true; fi; done
    if ! "$remaining"; then break; fi
    sleep 0.15
  done
  for pid in "${pids[@]}"; do
    if kill -0 "$pid" 2>/dev/null; then printf 'Desktop process did not stop (PID %s).\n' "$pid" >&2; exit 1; fi
  done
  for port in "$api_port" "$bridge_port"; do
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN -t >/dev/null; then printf 'A service is still listening.\n' >&2; exit 1; fi
  done
  cp "$state/window-evidence.json" "$state/$phase.json"
  printf 'Passed %s launch and shutdown.\n' "$phase"
done
if [[ $mode == offline-example ]]; then
  "$app/Contents/Resources/node/bin/node" --input-type=module - "$state/Agent" <<'CHECK_EMPTY_MODELS'
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const read = name => {
  const file = join(process.argv[2], name);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
};
const models = Object.keys(read("models.json").providers ?? {}).length;
const accounts = Object.keys(read("auth.json")).length;
assert.equal(models, 0, "The isolated example contains a configured provider");
assert.equal(accounts, 0, "The isolated example contains accounts");
console.log("Isolated configuration stayed empty (0 providers, 0 accounts).");
CHECK_EMPTY_MODELS
  bundle_record after
  codesign --verify --strict "$app"
  cmp "$output/before-files.sha256" "$output/after-files.sha256"
  cmp "$output/before-archive.sha256" "$output/after-archive.sha256"
  cp "$state/Onboarding-example-review.png" "$output/"
  cp "$state/Onboarding-example-setup.png" "$output/"
  cp "$state/first.json" "$output/offline-example.json"
  exit 0
fi
if [[ $mode == terminal-* ]]; then
  codesign --verify --strict "$app"
  for shot in "$state"/Terminal-*.png; do if [[ -f "$shot" ]]; then cp "$shot" "$output/"; fi; done
  cp "$state/first.json" "$output/$mode-first.json"
  if [[ $mode == terminal-release ]]; then cp "$state/restart.json" "$output/$mode-restart.json"; fi
  exit 0
fi
if [[ $mode == unavailable ]]; then
  test ! -s "$state/onboarding-calls.jsonl"
  cp "$state/Onboarding-unavailable.png" "$output/onboarding-unavailable.png"
  cp "$state/first.json" "$output/onboarding-unavailable.json"
  exit 0
fi
if [[ $mode != workspace ]]; then
  expected=首次
  if [[ $mode == baseline ]]; then expected=基线; fi
  "$app/Contents/Resources/node/bin/node" --input-type=module -e '
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    const rows = readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse);
    assert.deepEqual(rows.map(row => row.prompt), [process.argv[2]+"模型验收-010","重开模型验收-010"]);
    assert.ok(rows.every(row => row.model === "native-first-010"));
  ' "$state/onboarding-calls.jsonl" "$expected"
  for stage in open invalid reply; do cp "$state/Onboarding-$stage.png" "$output/$mode-$stage.png"; done
  cp "$state/onboarding-calls.jsonl" "$output/$mode-provider-calls.jsonl"
  cp "$state/first.json" "$output/$mode-first.json"
  cp "$state/restart.json" "$output/$mode-restart.json"
  exit 0
fi
cp "$state/LabPilot.png" "$output/LabPilot-Research.png"
cp "$state/Palette.png" "$output/LabPilot-Palette.png"
cp "$state/Narrow.png" "$output/LabPilot-Narrow.png"
cp "$state/RunCenter.png" "$output/LabPilot-RunCenter.png"
cp "$state/Dialogue.png" "$output/LabPilot-Dialogue.png"
cp "$state/DialogueNarrow.png" "$output/LabPilot-Dialogue-Narrow.png"
for shot in Team-Default.png Team-Tasks.png Team-Narrow-Tasks.png Team-Message-Collapsed.png Team-Message-Expanded.png Team-Message-Narrow.png Team-Reading-Wide.png Team-Reading-Narrow.png; do
  if [[ -f "$state/$shot" ]]; then cp "$state/$shot" "$output/$shot"; fi
done
python3 -c 'import json,pathlib,sys; p=pathlib.Path(sys.argv[1]); print(json.dumps({"first":json.loads((p/"first.json").read_text()),"restart":json.loads((p/"restart.json").read_text()),"services":json.loads((p/"service-evidence.json").read_text()),"loopbackOnly":True,"allProcessesStopped":True},indent=2))' "$state" | tee "$output/desktop-workspace-verification.json"
