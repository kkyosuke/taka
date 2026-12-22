#!/usr/bin/env bash
set -euo pipefail
args=(--config "${TAKA_SCAN_CONFIG:-.gitleaks.toml}" --ignore-gitleaks-allow --gitleaks-ignore-path /dev/null --redact=100 --no-banner --no-color)
case "${1:-}" in
  staged)
    for role in GIT_AUTHOR_IDENT GIT_COMMITTER_IDENT; do
      ident=$(git var "$role")
      if ! [[ "$ident" =~ \<[[:alnum:]+._-]+@users\.noreply\.github\.com\> ]]; then
        echo "Use your GitHub noreply address for both author and committer." >&2
        exit 1
      fi
    done
    args+=(--staged)
    ;;
  history)
    [[ $(git rev-parse --is-shallow-repository) == false ]] || { echo 'Full history required.' >&2; exit 1; }
    args+=(--log-opts='--full-history -m HEAD')
    ;;
  *) exit 2 ;;
esac
gitleaks git "${args[@]}" .
