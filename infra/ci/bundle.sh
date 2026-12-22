#!/usr/bin/env bash
# The deploy jobs keep using the ID and digest checked by Actions. The
# optional age key is available only when restoring that exact artifact.
set -euo pipefail
umask 077
archive="${RUNNER_TEMP:?}/release.tar"
tools="$RUNNER_TEMP/taka-tools"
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
    tar -cf "$archive" app/.generated/release.json app/.open-next/upload/worker.js \
      app/.open-next/assets cron/dist/index.js infra/dist/index.js
    tar -df "$archive"
    if [[ -n "${TAKA_RELEASE_RECIPIENT:-}" ]]; then
      "$tools/age" -r "$TAKA_RELEASE_RECIPIENT" -o "$archive.age" "$archive"
      archive="$archive.age"
    fi
    printf 'path=%s\n' "$archive" >> "${GITHUB_OUTPUT:?}"
    ;;
  restore)
    if [[ -n "${TAKA_RELEASE_RECIPIENT:-}" ]]; then
      [[ -f "$archive.age" && ! -e "$archive" && -n "${TAKA_RELEASE_IDENTITY:-}" ]] || exit 1
      "$tools/age" --decrypt -i - -o "$archive" "$archive.age" <<<"$TAKA_RELEASE_IDENTITY"
    else
      [[ -f "$archive" && ! -e "$archive.age" ]] || exit 1
    fi
    unset TAKA_RELEASE_IDENTITY
    tar -xf "$archive" --no-same-owner
    verify_release
    ;;
  *) exit 2 ;;
esac
