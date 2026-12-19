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
# Only the public key reaches the runner. Publish ciphertext after successful encryption.
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
curl -fsSL --retry 3 --max-time 60 https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz -o "$dir/age.tar.gz"
echo "63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd  $dir/age.tar.gz" | sha256sum -c
tar -xzf "$dir/age.tar.gz" -C "$dir" age/age
(
  cd app/test-results
  find . -type f \( -name 'test-failed-*.png' -o -name trace.zip -o -name results.json \) -print0 |
    tar -czf - --null -T - | "$dir/age/age" -r "$TAKA_E2E_RECIPIENT" -o "$dir/details.age"
)
mv "$dir/details.age" "$out/details.tar.gz.age"
