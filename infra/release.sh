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

# On the first run the database must exist before any code receives traffic.
pulumi up "${args[@]}" --yes --target "urn:pulumi:${stack}::taka::cloudflare:index/d1Database:D1Database::taka-db"
database_id=$(pulumi stack output databaseId --stack "$stack")
[[ "$database_id" =~ ^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$ && "$database_id" != 00000000-0000-0000-0000-000000000000 ]] || { echo "Invalid D1 ID" >&2; exit 1; }
(
  cd ../app
  file=$(mktemp ".wrangler-$stack-XXXXXXXX.json")
  trap 'rm -f "$file"' EXIT
  node -e 'const config=require("./wrangler.json"); config.d1_databases[0].database_id=process.argv[1]; config.d1_databases[0].database_name="taka-"+process.argv[2]; console.log(JSON.stringify(config))' "$database_id" "$stack" > "$file"
  CI=true ../node_modules/.bin/wrangler d1 migrations apply DB --remote --config "$file"
)
pulumi up "${args[@]}" --yes
node smoke.mjs
