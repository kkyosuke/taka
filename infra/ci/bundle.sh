#!/usr/bin/env bash
set -euo pipefail
umask 077
dir="${RUNNER_TEMP:?}/taka-bundle"
archive="$dir/release.tar.gz"
verify_release() {
  node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
import { deploymentRelease } from "./app/scripts/deployment-release.mjs";
const expected = deploymentRelease(process.env);
const built = JSON.parse(readFileSync("app/.generated/release.json", "utf8"));
if (!expected || built?.sequence !== expected.sequence || built.revision !== expected.revision)
  throw Error("Build metadata does not match this workflow");
JS
}
# Next generates private keys inside the server bundle. Only publish ciphertext.
protect_archive() {
  if [[ ! ${TAKA_RELEASE_KEY:-} =~ ^[a-fA-F0-9]{64}$ ]]; then
    echo "::error::Set the TAKA_RELEASE_KEY repository secret before deployment (see docs/deployment.md)." >&2
    exit 1
  fi
  local passphrase=$TAKA_RELEASE_KEY
  unset TAKA_RELEASE_KEY
  GNUPGHOME=$(mktemp -d)
  export GNUPGHOME
  trap 'rm -rf "$GNUPGHOME"' EXIT
  gpg --batch --yes --no-symkey-cache --pinentry-mode loopback --passphrase-fd 3 "$@" 3<<<"$passphrase"
}
case "${1:-}" in
  pack)
    verify_release
    mkdir -p "$dir"
    # Exact Pulumi inputs. Never include .data, .env, test results or state.
    tar -czf "$archive" app/.generated/release.json app/.open-next/{assets,upload/worker.js} \
      cron/dist/index.js infra/dist/index.js
    sha256sum "$archive" | awk '{print "digest=" $1}' >> "${GITHUB_OUTPUT:?}"
    ;;
  seal)
    protect_archive --cipher-algo AES256 --compress-algo none --symmetric --output "$archive.gpg" "$archive"
    ;;
  restore)
    [[ ${BUNDLE_DIGEST:-} =~ ^[0-9a-f]{64}$ ]] || exit 1
    protect_archive --decrypt --output "$archive" "$archive.gpg"
    printf '%s  %s\n' "$BUNDLE_DIGEST" "$archive" | sha256sum --check
    tar -xzf "$archive" --no-same-owner
    verify_release
    ;;
  *) exit 2 ;;
esac
