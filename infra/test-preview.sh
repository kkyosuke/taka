#!/usr/bin/env bash
# Only the local filesystem backend and fictitious credentials are used.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p dist
bash tests/vapid.sh
state=$(mktemp -d)
export PULUMI_BACKEND_URL="file://$state" PULUMI_CONFIG_PASSPHRASE=test-only PULUMI_SKIP_UPDATE_CHECK=true
export CLOUDFLARE_API_TOKEN=0000000000000000000000000000000000000001
export CLOUDFLARE_ACCOUNT_ID=00000000000000000000000000000001
export CLOUDFLARE_CUSTOM_DOMAIN=taka.example.org BETTER_AUTH_SECRET=00000000000000000000000000000003
export TAKA_DEV_ACCESS_EMAILS=preview@example.org
export GEMINI_API_KEY=synthetic-preview-key
export TAKA_GITHUB_APP_SLUG=taka-preview TAKA_GITHUB_CLIENT_ID=Iv1.local-preview
export TAKA_GITHUB_CLIENT_SECRET=synthetic-preview-github-secret
export TAKA_CRON_SECRET=00000000000000000000000000000004 TAKA_EMAIL_FROM=test@example.org
cp Pulumi.yaml "$state/"
node tests/preview.mjs "$state"
