#!/usr/bin/env bash
set -euo pipefail
dir=${1:?Specify a local tools directory}
mkdir -p "$dir"
curl -fsSL --retry 3 --max-time 60 https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz -o "$dir/age.tar.gz"
echo "63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd  $dir/age.tar.gz" | sha256sum -c
tar -xzf "$dir/age.tar.gz" -C "$dir" --strip-components=1 age/age age/age-keygen
