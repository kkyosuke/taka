#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

stack=${2:?Specify dev or prd}
case "$stack" in dev|prd) ;; *) exit 2 ;; esac
case "$1" in preview|up) ;; *) exit 2 ;; esac
bucket=$(node preflight.mjs "$stack")
export PULUMI_BACKEND_URL="s3://${bucket}?endpoint=https://${CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com&region=auto&s3ForcePathStyle=true&awssdk=v2"
export AWS_EC2_METADATA_DISABLED=true AWS_REQUEST_CHECKSUM_CALCULATION=when_required AWS_RESPONSE_CHECKSUM_VALIDATION=when_required
export PULUMI_SKIP_UPDATE_CHECK=true
stack_args=("$stack" --non-interactive)
if [[ "${CREATE_STACK:-false}" == true ]]; then stack_args+=(--create); fi
pulumi stack select "${stack_args[@]}" || {
  echo "::error title=Pulumi state::Check R2 bucket, Object Read and Write credentials, stack initialization and passphrase." >&2
  exit 1
}
args=(--stack "$stack" --non-interactive)
pulumi preview "${args[@]}" || {
  echo "::error title=Pulumi preview::Check the provider error, including account access and Zone Read for the custom domain." >&2
  exit 1
}
if [[ "$1" == preview ]]; then exit 0; fi

fail() {
  echo "::error title=Deployment failed::$1" >&2
  exit 1
}

# Only fixed resource types and error markers may appear in check annotations.
log=$(mktemp)
trap 'rm -f "$log"' EXIT
apply() {
  local stage=$1 markers
  local resources='AiGateway|AccountToken|R2Bucket|D1Database|WorkerVersion|WorkersDeployment|WorkersCustomDomain|WorkersCronTrigger|Product|Price|WebhookEndpoint|PortalConfiguration|ZeroTrustAccessApplication|ZeroTrustAccessPolicy'
  local http='400 Bad Request|401 Unauthorized|403 Forbidden|404 Not Found|409 Conflict|413 Request Entity Too Large|429 Too Many Requests'
  local errors='Authentication error|already exists|not enabled|exceeded|not authorized|permission denied|invalid binding|timed out|not found'
  shift
  pulumi up "${args[@]}" --yes "$@" 2>&1 | tee "$log" || {
    markers=$(grep -Ei 'error|failed|forbidden|unauthorized' "$log" |
      grep -Eow "$resources|$http|$errors" | sort -u | paste -sd ' ' || true)
    if [[ $stage == Storage && $markers == *403* ]]; then
      fail "Check account Workers R2 Storage Edit and D1 Edit permissions. $markers"
    fi
    if [[ $markers == *AiGateway* && $markers == *403* ]]; then
      fail "Check account AI Gateway Edit permission. $markers"
    fi
    if [[ $markers == *AccountToken* && $markers == *403* ]]; then
      fail "Check account Account API Tokens Edit permission. $markers"
    fi
    if [[ $markers == *ZeroTrustAccess* && $markers == *403* ]]; then
      fail "Check account Access: Apps and Policies Edit permission. $markers"
    fi
    fail "$stage failed. $markers"
  }
}

# On the first run both storage resources must exist before any code receives traffic.
apply Storage \
  --target "urn:pulumi:${stack}::taka::cloudflare:index/d1Database:D1Database::taka-db" \
  --target "urn:pulumi:${stack}::taka::cloudflare:index/r2Bucket:R2Bucket::taka-attachments"
database_id=$(pulumi stack output databaseId --stack "$stack") || fail "Cannot read D1 ID"
[[ "$database_id" =~ ^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ && "$database_id" != 00000000-0000-0000-0000-000000000000 ]] || fail "Invalid D1 ID"
(
  cd ../app
  file=$(mktemp ".wrangler-$stack-XXXXXXXX.json")
  trap 'rm -f "$file"' EXIT
  node -e 'const config=require("./wrangler.json"); config.d1_databases[0].database_id=process.argv[1]; config.d1_databases[0].database_name="taka-"+process.argv[2]; console.log(JSON.stringify(config))' "$database_id" "$stack" > "$file"
  CI=true ../node_modules/.bin/wrangler d1 migrations apply DB --remote --config "$file" || fail "D1 migrations failed"
)
apply Workers
node smoke.mjs "$stack"
