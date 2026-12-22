#!/usr/bin/env bash
# GitHub-hosted Linux x64. Other platforms can install the same release locally.
set -euo pipefail
dest=${1:?Specify a local tools directory}
mkdir -p "$dest"
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
archive="$dir/gitleaks.tar.gz"
curl -fsSL --retry 3 --max-time 90 \
  https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz -o "$archive"
echo "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb  $archive" | sha256sum -c
tar xzf "$archive" -C "$dest" gitleaks
