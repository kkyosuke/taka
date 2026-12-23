#!/usr/bin/env bash
# GitHub Actions ubuntu-24.04 (x64)
set -euo pipefail
cd "$(mktemp -d)"
cli=pulumi-v3.280.0-linux-x64.tar.gz
provider=pulumi-resource-cloudflare-v6.25.0-linux-amd64.tar.gz
stripe_provider=pulumi-resource-stripe-v0.0.28-linux-amd64.tar.gz
curl -fsSL --retry 3 "https://github.com/pulumi/pulumi/releases/download/v3.280.0/$cli" -o "$cli"
curl -fsSL --retry 3 "https://github.com/pulumi/pulumi-cloudflare/releases/download/v6.25.0/$provider" -o "$provider"
curl -fsSL --retry 3 "https://github.com/georgegebbett/pulumi-stripe/releases/download/v0.0.28/$stripe_provider" -o "$stripe_provider"
echo "f964ca7f939b6a991ed69708f8635b873bcebdef5b0e4d01f7fcf50a87d89642  $cli" | sha256sum -c
echo "7454a788fda0f1d269d00d1249603a728c6af59fe0707c5e89da4fe71d72d98c  $provider" | sha256sum -c
echo "3451a3f9cf0603498c088c2227987f1bf6f07054900b62a5db8265bdddd24007  $stripe_provider" | sha256sum -c
tar -xzf "$cli"
echo "$PWD/pulumi" >> "$GITHUB_PATH"
./pulumi/pulumi plugin install resource cloudflare 6.25.0 --file "$provider"
./pulumi/pulumi plugin install resource stripe 0.0.28 --file "$stripe_provider"
