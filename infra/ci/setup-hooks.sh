#!/usr/bin/env bash
# Install a snapshot so a branch checkout cannot replace executable hook code.
set -euo pipefail
[[ -z $(git config --get core.hooksPath || true) ]] || { echo 'Keep existing hooks and call scan.sh staged manually.' >&2; exit 1; }
hooks=$(git rev-parse --git-path hooks)
tools=$(git rev-parse --git-common-dir)/taka-tools
if [[ -e "$hooks/pre-commit" ]] && ! grep -q '^# TAKA credential check$' "$hooks/pre-commit"; then
  echo 'Existing hook found. No changes made.' >&2
  exit 1
fi
mkdir -p "$hooks" "$tools"
if [[ ! -x "$tools/gitleaks" ]]; then
  command -v gitleaks >/dev/null || bash infra/ci/install-gitleaks.sh "$tools"
fi
install -m 644 infra/ci/scan.sh .gitleaks.toml "$tools/"
install -m 755 infra/ci/pre-commit "$hooks/pre-commit"
