#!/usr/bin/env bash
set -euo pipefail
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
case "${1:-}" in
  pack)
    verify_release
    mkdir -p "$dir"
    # Exact Pulumi inputs. Never include .data, .env, test results or state.
    tar -czf "$archive" app/.generated/release.json app/.open-next/{assets,upload/worker.js} \
      cron/dist/index.js infra/dist/index.js
    sha256sum "$archive" | awk '{print "digest=" $1}' >> "${GITHUB_OUTPUT:?}"
    ;;
  restore)
    [[ ${BUNDLE_DIGEST:-} =~ ^[0-9a-f]{64}$ ]] || exit 1
    printf '%s  %s\n' "$BUNDLE_DIGEST" "$archive" | sha256sum --check
    tar -xzf "$archive" --no-same-owner
    verify_release
    ;;
  *) exit 2 ;;
esac
