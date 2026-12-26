#!/usr/bin/env bash
set -euo pipefail
out="${RUNNER_TEMP:?}/taka-diagnostics"
mkdir -p "$out"
node infra/ci/e2e-report.mjs app/test-results/results.json "$out/report.json"
if [[ -z "${TAKA_E2E_RECIPIENT:-}" ]]; then
  echo "::notice::No age recipient. Only the redacted test summary is available."
  exit 0
fi
[[ "$TAKA_E2E_RECIPIENT" =~ ^age1[a-z0-9]+$ ]] || { echo "::error::Invalid age recipient"; exit 1; }
if [[ ! -d app/test-results ]]; then
  echo "::notice::No test-results directory. Only the redacted test summary is available."
  exit 0
fi
# Only the public key reaches the runner. Publish ciphertext after successful encryption.
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
bash infra/ci/install-age.sh "$dir"
(
  cd app/test-results
  find . -type f \( -name 'test-failed-*.png' -o -name trace.zip -o -name results.json \) -print0 |
    tar -czf - --null -T - | "$dir/age" -r "$TAKA_E2E_RECIPIENT" -o "$dir/details.age"
)
mv "$dir/details.age" "$out/details.tar.gz.age"
