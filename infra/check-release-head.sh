#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '::error title=Deployment guard::%s\n' "$1" >&2
  exit 1
}
valid_sha() {
  [[ "$1" =~ ^[0-9a-f]{40}$ && "$1" != 0000000000000000000000000000000000000000 ]]
}

valid_sha "${GITHUB_SHA:-}" || fail "Invalid workflow commit SHA. Pulumi will not run."
if ! response=$(gh api "repos/${GITHUB_REPOSITORY:?}/git/ref/heads/${GITHUB_REF_NAME:?}" \
  --jq 'select(.object.type == "commit" and (.object.sha | type) == "string") | [.ref, .object.sha] | @tsv' 2>/dev/null); then
  fail "Cannot read the current branch head from GitHub. Pulumi will not run."
fi
head=${response#*$'\t'}
[[ "$response" == "refs/heads/$GITHUB_REF_NAME"$'\t'"$head" ]] && valid_sha "$head" ||
  fail "GitHub did not return a valid SHA for the requested branch. Pulumi will not run."

if [[ "$head" == "$GITHUB_SHA" ]]; then
  printf 'current=true\n' >> "${GITHUB_OUTPUT:?}"
else
  printf 'current=false\n' >> "${GITHUB_OUTPUT:?}"
  printf '::notice title=Deployment superseded::Workflow commit %s is no longer the branch head (%s). Pulumi skipped.\n' "$GITHUB_SHA" "$head"
  printf '### Deployment superseded\n\nWorkflow commit `%s` is no longer the branch head (`%s`). Pulumi was not run.\n' \
    "$GITHUB_SHA" "$head" >> "${GITHUB_STEP_SUMMARY:?}"
fi
