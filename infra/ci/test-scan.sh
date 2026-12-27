#!/usr/bin/env bash
# Synthetic keys only. A broken scanner must not be mistaken for a detected leak.
set -euo pipefail
root=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git init -q "$tmp"
cp .gitleaks.toml "$tmp/"
cd "$tmp"
git config user.name test
git config user.email test@users.noreply.github.com
scan() { bash "$root/infra/ci/scan.sh" "$1" >out 2>&1; }
reject() {
  if scan "$1"; then echo "Unexpected acceptance ($1)" >&2; exit 1; fi
  grep -q "leaks found" out
  ! grep -Fq "$token" out || exit 1
}
printf 'TAKA_API_KEY=$TAKA_API_KEY\n' > sample
git add sample
scan staged
if GIT_AUTHOR_EMAIL=private@example.test scan staged; then exit 1; fi
grep -q noreply out
if GIT_COMMITTER_EMAIL=private@example.test scan staged; then exit 1; fi
grep -q noreply out
payload=$(printf 'X%.0s' {1..43})
for token in "taka_$payload" "taka_mcp_$payload" "00000000-0000-4000-b000-000000000000.$payload.$payload" \
  "\"d\":\"$payload\"" "TAKA_CRON_SECRET=$(openssl rand -hex 24)" "TAKA_RELEASE_IDENTITY=$(openssl rand -hex 32)" \
  "AI_GATEWAY_TOKEN=$(openssl rand -hex 24)" "TAKA_GITHUB_CLIENT_SECRET=$(openssl rand -hex 24)"; do
  printf '%s\n' "$token" >sample
  git add sample
  reject staged
done
git commit -qm fixture
echo clean >sample
git commit -qam removed
reject history
echo 'Credential, email and removed-secret checks passed.'
