#!/usr/bin/env bash
# Copies the esbuild bundles into the dist package (no native file to copy any more).
# Usage: bash packages/queue-cli/ci/scripts/copy-bundles.sh
set -euo pipefail

QUEUE_DIST_BUNDLE="packages/queue-cli/dist-bundle"

cp "$QUEUE_DIST_BUNDLE/queue.cjs"              packages/queue-cli-dist/queue.cjs
cp "$QUEUE_DIST_BUNDLE/queue-updater.cjs"      packages/queue-cli-dist/queue-updater.cjs
cp "$QUEUE_DIST_BUNDLE/queue-daemon.cjs"       packages/queue-cli-dist/queue-daemon.cjs
cp "$QUEUE_DIST_BUNDLE/queue-relay-daemon.cjs" packages/queue-cli-dist/queue-relay-daemon.cjs
cp -r "$QUEUE_DIST_BUNDLE/plugins"            packages/queue-cli-dist/plugins
cp -r "$QUEUE_DIST_BUNDLE/app-module"          packages/queue-cli-dist/app-module
echo "queue bundles copied"
