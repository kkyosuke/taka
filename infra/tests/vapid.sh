#!/usr/bin/env bash
# Test only a disposable project on a local backend. No deployment credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
state=$(mktemp -d)
export PULUMI_BACKEND_URL="file://$state" PULUMI_CONFIG_PASSPHRASE=test-only PULUMI_SKIP_UPDATE_CHECK=true
project=$(mktemp -d "$PWD/dist/keys-XXXXXXXX")
printf 'name: push-test\nruntime:\n  name: nodejs\n  options:\n    typescript: false\nmain: index.mjs\n' > "$project/Pulumi.yaml"
bun build tests/vapid.mjs --target node --format esm --packages external --outfile "$project/index.mjs"
cd "$project"
unset TEST_KEY
for stack in dev prd; do
  pulumi stack init "$stack" --non-interactive
  pulumi up --yes --non-interactive
  pulumi stack export | node --input-type=module -e '
    import assert from "node:assert/strict";
    import { readFileSync } from "node:fs";
    const { deployment } = JSON.parse(readFileSync(0,"utf8"));
    const key = deployment.resources.find(r => r.urn.endsWith("::web-push-key"));
    assert.ok(key.protect && key.outputs.jwk.ciphertext);
    assert.ok(deployment.resources[0].outputs.fingerprint.ciphertext);
  '
  fingerprint=$(pulumi stack output fingerprint --show-secrets)
  [[ -n "$fingerprint" && "$fingerprint" != "${previous:-}" ]]
  pulumi up --yes --expect-no-changes --non-interactive
  [[ "$(pulumi stack output fingerprint --show-secrets)" == "$fingerprint" ]]
  previous=$fingerprint
done
export TEST_KEY
TEST_KEY=$(node -e 'process.stdout.write(JSON.stringify(require("node:crypto").generateKeyPairSync("ec",{namedCurve:"prime256v1"}).privateKey.export({format:"jwk"})))')
pulumi up --yes --non-interactive
[[ "$(pulumi stack output fingerprint --show-secrets)" == "$(node -p 'JSON.parse(process.env.TEST_KEY).x')" ]]
