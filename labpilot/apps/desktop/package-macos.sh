#!/bin/bash
set -euo pipefail
umask 022
export COPYFILE_DISABLE=1

desktop=$(cd "$(dirname "$0")" && pwd -P)
repo=$(cd "$desktop/../../.." && pwd -P)
web="$repo/labpilot/apps/web"
: "${LABPILOT_NODE_HOME:?Set the directory containing the installed arm64 Node.js distribution}"
: "${LABPILOT_PYTHON_ARCHIVE:?Set the path to the official Astral install-only arm64 Python archive}"
: "${LABPILOT_WHEELHOUSE:?Set the path to a wheelhouse for python-requirements.txt}"
: "${LABPILOT_PI_RPC_BUNDLE:?Set the path to the compiled Pi RPC bundle including team timeout settings}"
[[ $(uname -m) == arm64 && $(uname -s) == Darwin ]]
node="$LABPILOT_NODE_HOME/bin/node"
[[ $("$node" -p 'process.platform + ":" + process.arch') == darwin:arm64 ]]
[[ $("$node" -p 'process.versions.node.split(".")[0]') == 24 ]]
printf '%s  %s\n' '89ce773f5eb6f072ceea3a30d86258ecd5d02ea0f8e87fda0b940b9067aebf81' "$LABPILOT_PYTHON_ARCHIVE" | shasum -a 256 -c -
output=${1:?Pass an existing output directory outside the checkout}
output=$(cd "$output" && pwd -P)
case "$output/" in "$repo/"*) echo "Use an output directory outside the checkout." >&2; exit 1 ;; esac
app_name=LabPilot
compile_flags=()
case "${LABPILOT_MAC_EDITION:-standard}" in
  standard) archive="$output/LabPilot-macOS-arm64-v0.54-rebuilt-test.zip" ;;
  isolated-test)
    app_name="LabPilot 0.54 Test"
    compile_flags=(-D LABPILOT_ISOLATED_TEST_BUILD)
    archive="$output/LabPilot-macOS-arm64-v0.54-isolated-test.zip"
    ;;
  *) echo "Unknown LabPilot Mac edition." >&2; exit 1 ;;
esac
if [[ -e "$output/$app_name.app" || -e "$archive" ]]; then
  echo "The output directory already contains a LabPilot package." >&2
  exit 1
fi
sdk=$(xcrun --sdk macosx --show-sdk-path)
[[ -d "$sdk" ]]
[[ -f "$LABPILOT_NODE_HOME/LICENSE" && -f "$LABPILOT_NODE_HOME/README.md" ]]
[[ -d "$LABPILOT_WHEELHOUSE" && -r "$LABPILOT_PI_RPC_BUNDLE/rpc-entry.js" ]]
work=$(mktemp -d "/private/tmp/LabPilot-build.XXXXXX")
contents="$work/$app_name.app/Contents"
resources="$contents/Resources"
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$contents/MacOS" "$resources/node/bin" "$resources/api" "$resources/web" \
  "$resources/labpilot/apps/web/src/agent" "$resources/labpilot/apps/web/bridge" "$resources/labpilot/apps/pi-extension"
cp "$desktop/Info.plist" "$contents/Info.plist"
if [[ ${#compile_flags[@]} -gt 0 ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier org.labpilot.desktop.test.v054" \
    -c "Set :CFBundleName $app_name" -c "Set :CFBundleDisplayName $app_name" "$contents/Info.plist"
fi
mkdir "$work/Pilot.iconset"
swift -sdk "$sdk" -module-cache-path "$work/module-cache" "$desktop/PilotIcon.swift" "$work/Pilot.iconset"
iconutil -c icns "$work/Pilot.iconset" -o "$resources/Pilot.icns"
cp "$desktop/"{api-entry.py,supervisor.mjs,verify-services.mjs,verify-window.js,verify-onboarding.js,verify-terminal-ui.js} "$resources/"
cp "$LABPILOT_NODE_HOME/"{LICENSE,README.md} "$resources/node/"
cp "$node" "$resources/node/bin/node"
cp "$repo/LICENSE" "$resources/Pi-LICENSE"
cp "$web/node_modules/marked/LICENSE" "$resources/Marked-LICENSE"
cp -R "$repo/labpilot/services/api/app" "$resources/api/"
find "$resources/api" -name '__pycache__' -type d -prune -exec rm -rf {} +
cp "$web/src/agent/"{knowledge-wire,evidence-wire,private-draft-wire,bridge-wire}.ts "$resources/labpilot/apps/web/src/agent/"
cp -R "$web/bridge/research-pack" "$resources/labpilot/apps/web/bridge/"
mkdir -p "$resources/labpilot/apps/web/bridge/material-benchmark"
for file in benchmark.mjs local-benchmark.mjs routing.mjs; do
  cp "$web/bridge/material-benchmark/$file" "$resources/labpilot/apps/web/bridge/material-benchmark/"
done
cp "$web/bridge/"*.mjs "$web/bridge/permissions.ts" "$web/bridge/terminal-helper.py" "$resources/labpilot/apps/web/bridge/"
find "$resources/labpilot/apps/web/bridge" \( -name '*.test.mjs' -o -name '*.smoke.mjs' \) -delete
cp "$repo/labpilot/apps/pi-extension/"*.ts "$resources/labpilot/apps/pi-extension/"
"$node" "$web/node_modules/vite/bin/vite.js" build --config "$web/vite.config.ts" "$web" --outDir "$resources/web" --emptyOutDir

# Copy compiled workspace modules and installed dependencies. Workspace links are relative to Resources.
for name in agent ai chord client coding-agent protocol server session-backends/sqlite-node telemetry tui; do
  source_dir="$repo/packages/$name"
  target_dir="$resources/packages/$name"
  mkdir -p "$target_dir"
  cp "$source_dir/package.json" "$target_dir/"
  if [[ -d "$source_dir/dist" ]]; then cp -R "$source_dir/dist" "$target_dir/"; fi
done
for file in README.md CHANGELOG.md; do cp "$repo/packages/coding-agent/$file" "$resources/packages/coding-agent/"; done
pi_bundle="$resources/packages/coding-agent/dist/bundle"
rm -rf -- "$pi_bundle"
cp -R "$LABPILOT_PI_RPC_BUNDLE" "$pi_bundle"
rsync -a --exclude='.bin' --exclude='.package-lock.json' --exclude='@biomejs' --exclude='@rolldown' \
  --exclude='@esbuild' --exclude='@typescript' --exclude='typescript' --exclude='vitest' \
  --exclude='lightningcss-darwin-arm64' --exclude='@types' "$repo/node_modules/" "$resources/node_modules/"
cp -R "$web/node_modules/"{ws,jsonc-parser} "$resources/node_modules/"
# Remove workspace aliases for development-only packages outside the packaged runtime.
find "$resources/node_modules" -type l -print0 | while IFS= read -r -d "" link; do
  if [[ ! -e "$link" ]]; then rm "$link"; fi
done

# Use the staged extension's discovery list and verify prompts with the bundled runtime.
(
  cd "$resources/labpilot/apps/pi-extension"
  "$resources/node/bin/node" --input-type=module - "$repo/labpilot/apps/pi-extension" <<'BUNDLE_SKILLS'
import assert from "node:assert/strict";
import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { loadSkills } from "@earendil-works/pi-coding-agent";
import labPilotExtension from "./index.ts";
import { subagentRoles } from "./subagent-roles.ts";
import { createSubagentPrompt } from "./subagents.ts";

let discover;
labPilotExtension({
  on(event, handler) { if (event === "resources_discover") discover = handler; },
  registerTool() {},
});
const { skillPaths } = await discover();
const cwd = process.cwd();
for (const target of skillPaths) {
  const path = relative(cwd, target);
  assert.match(path, /^skills\/labpilot(?:-[a-z-]+)?\/SKILL\.md$/);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(join(process.argv[2], path), target);
}
const { skills, diagnostics } = loadSkills({ cwd, agentDir: cwd, skillPaths, includeDefaults: false });
assert.deepEqual(diagnostics, []);
assert.equal(skills.length, skillPaths.length);
for (const role of subagentRoles) await createSubagentPrompt(role, cwd);
BUNDLE_SKILLS
)

tar -xzf "$LABPILOT_PYTHON_ARCHIVE" -C "$resources"
python="$resources/python/bin/python3"
"$python" -I -m pip --isolated install --no-index --no-compile --only-binary=:all: \
  --find-links "$LABPILOT_WHEELHOUSE" -r "$desktop/python-requirements.txt"
"$python" -I -c 'import ssl, sqlite3, fastapi, pydantic, uvicorn; assert pydantic.VERSION == "2.10.6"'
CLANG_MODULE_CACHE_PATH="$work/module-cache" swiftc -parse-as-library -swift-version 5 \
  ${compile_flags[@]+"${compile_flags[@]}"} -target arm64-apple-macos14.0 -sdk "$sdk" -O "$desktop/LabPilot.swift" -o "$contents/MacOS/LabPilot"
xattr -cr "$work/$app_name.app"
codesign --force --sign - "$work/$app_name.app"
codesign --verify --strict "$work/$app_name.app"
ditto -c -k --norsrc --noextattr --keepParent "$work/$app_name.app" "$work/LabPilot.zip"
mv "$work/$app_name.app" "$output/$app_name.app"
mv "$work/LabPilot.zip" "$archive"
shasum -a 256 "$archive"
