#!/usr/bin/env bash
# Generates the ONE package directory of queue-cli (JS shim + package.json) for npm publish: no platform package, no native file.
# Called by CI before copy-bundles.sh. Not needed locally.
# Usage: bash packages/queue-cli/ci/scripts/generate-dist-package.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TEMPLATES_DIR="$SCRIPT_DIR/../templates"
REGISTRY="https://npm.pkg.github.com/"
CLI="queue"

dir="packages/${CLI}-cli-dist"
mkdir -p "$dir/bin"

cat > "$dir/package.json" <<PKG
{
  "name": "@wadeck-app/${CLI}-cli",
  "version": "0.0.0",
  "private": false,
  "type": "commonjs",
  "bin": {
    "${CLI}": "./bin/${CLI}.js"
  },
  "files": [
    "bin/",
    "${CLI}.cjs",
    "${CLI}-updater.cjs",
    "${CLI}-daemon.cjs",
    "${CLI}-relay-daemon.cjs",
    "plugins/",
    "app-module/",
    "package.json"
  ],
  "engines": {
    "node": ">=24"
  },
  "publishConfig": {
    "@wadeck-app:registry": "${REGISTRY}"
  }
}
PKG

sed -e "s/{{CLI_NAME}}/${CLI}/g" -e "s/{{PKG_PREFIX}}/${CLI}-cli/g" "$TEMPLATES_DIR/bin-shim.js.tmpl" > "$dir/bin/${CLI}.js"
echo "generated $dir/"
