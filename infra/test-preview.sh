#!/usr/bin/env bash
# Only the local filesystem backend and fictitious credentials are used.
set -euo pipefail
cd "$(dirname "$0")"
state=$(mktemp -d)
export PULUMI_BACKEND_URL="file://$state" PULUMI_CONFIG_PASSPHRASE=test-only PULUMI_SKIP_UPDATE_CHECK=true
export CLOUDFLARE_API_TOKEN=0000000000000000000000000000000000000001
export CLOUDFLARE_ACCOUNT_ID=00000000000000000000000000000001 CLOUDFLARE_ZONE_ID=00000000000000000000000000000002
export CLOUDFLARE_CUSTOM_DOMAIN=taka.example.org BETTER_AUTH_SECRET=00000000000000000000000000000003
export TAKA_CRON_SECRET=00000000000000000000000000000004 TAKA_EMAIL_FROM=test@example.org RESEND_API_KEY=fake
cp Pulumi.yaml "$state/"
pulumi -C "$state" stack init prd --no-select --non-interactive
pulumi preview --stack prd --non-interactive --config-file "$state/Pulumi.prd.yaml"
