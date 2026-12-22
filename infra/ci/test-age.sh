#!/usr/bin/env bash
set -euo pipefail
root=$PWD
tools="${RUNNER_TEMP:?}/taka-tools"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cd "$temp"
export RUNNER_TEMP="$temp" GITHUB_OUTPUT="$temp/output" GITHUB_ACTIONS=true
export GITHUB_RUN_NUMBER=19 GITHUB_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
ln -s "$tools" taka-tools
mkdir -p app/{.generated,.open-next/upload,.open-next/assets,scripts} cron/dist infra/dist
cp "$root/app/scripts/deployment-release.mjs" app/scripts/
echo '{"sequence":19,"revision":"aaaaaaaaaaaaaaaa"}' > app/.generated/release.json
echo "synthetic asset" > app/.open-next/assets/index.txt
touch app/.open-next/upload/worker.js cron/dist/index.js infra/dist/index.js
"$tools/age-keygen" -o key 2>/dev/null
TAKA_RELEASE_RECIPIENT=$("$tools/age-keygen" -y key)
export TAKA_RELEASE_RECIPIENT
bundle() { bash "$root/infra/ci/bundle.sh" "$1"; }
bundle pack
grep -Fxq "path=$temp/release.tar.age" output
mv release.tar original.tar
echo "changed" > app/.open-next/assets/index.txt
if bundle restore 2>/dev/null; then exit 1; fi
"$tools/age-keygen" -o wrong 2>/dev/null
if TAKA_RELEASE_IDENTITY=$(cat wrong) bundle restore 2>/dev/null; then exit 1; fi
TAKA_RELEASE_IDENTITY=$(cat key) bundle restore
cmp release.tar original.tar
grep -Fxq 'synthetic asset' app/.open-next/assets/index.txt
echo "Encrypted artifact and key checks passed."
