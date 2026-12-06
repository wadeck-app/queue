#!/usr/bin/env bash
# Smoke test of `queue cli update` and `queue cli rollback` on the GLOBAL install of a CI runner (never run it on a developer machine).
# Adapted from agent-fleet/ci/scripts/smoke-update-rollback.sh (flow-cli, commit 0126e1ee).
#
# Usage: bash smoke-update-rollback.sh <published version under test>
#
# Sequence: install the published version that precedes the one under test, check it, `queue cli update` (the updater of that older build
# installs the latest published one), check the state record, `queue cli rollback`, check that the older version is back and that the
# version rolled back from is blocked. Every failure is loud (exit 1 with the reason).
#
# The config files go to XDG_CONFIG_HOME (set by the caller to a folder of the runner temp directory, QUEUE_CONFIG_DIR must be unset);
# no daemon is started here.
set -euo pipefail

NEW="${1:?usage: smoke-update-rollback.sh <published version under test>}"
PKG="@wadeck-app/queue-cli"

fail() {
  echo "::error::smoke-update-rollback: $*" >&2
  exit 1
}

: "${XDG_CONFIG_HOME:?XDG_CONFIG_HOME must point to a folder of the runner temp directory}"
[ -z "${QUEUE_CONFIG_DIR:-}" ] || fail "QUEUE_CONFIG_DIR is set ($QUEUE_CONFIG_DIR): the files would not be under XDG_CONFIG_HOME"
STATE="$XDG_CONFIG_HOME/queue/update-state.json"
BLOCKED="$XDG_CONFIG_HOME/queue/blocked-versions.json"

# The published version just before the one under test (npm lists versions in publish order).
versions="$(npm view "$PKG" versions --json)"
OLD="$(printf '%s' "$versions" | node -p "const v = JSON.parse(require('fs').readFileSync(0, 'utf8')); const i = v.indexOf(process.argv[1]); i > 0 ? v[i - 1] : ''" "$NEW")"
[ -n "$OLD" ] || fail "no published version precedes $NEW (npm view versions: $versions)"
echo "older version: $OLD, version under test: $NEW"

npm install -g "$PKG@$OLD" --no-audit --no-fund
out="$(queue --version)"
[ "$out" = "$OLD" ] || fail "after installing $OLD, queue --version printed '$out'"

# The updater of the older build installs the latest published version (not necessarily $NEW if another build was published meanwhile).
# --cli-foreground: the shim discards the output of a command whose stdin is not a terminal
queue cli update --cli-foreground
[ -f "$STATE" ] || fail "queue cli update left no $STATE (the updater and the CLI must read the same config folder)"
echo "update-state.json after the update:"
cat "$STATE"
grep -q '"status": *"success"' "$STATE" || fail "update-state.json has no status success"
grep -q "\"previousVersion\": *\"$OLD\"" "$STATE" || fail "update-state.json previousVersion is not $OLD"

updated="$(queue --version)"
[ "$updated" != "$OLD" ] || fail "queue --version is still $OLD after queue cli update"
echo "updated to $updated"

# A command already ran above: the "Updated to" notice must not have consumed the record (this is what made rollback impossible).
queue cli version --cli-foreground >/dev/null 2>&1 || true
[ -f "$STATE" ] || fail "update-state.json was deleted by a command that ran after the update: queue cli rollback cannot work"

queue cli rollback --cli-foreground
back="$(queue --version)"
[ "$back" = "$OLD" ] || fail "after queue cli rollback, queue --version printed '$back', expected $OLD"
[ -f "$BLOCKED" ] || fail "queue cli rollback wrote no $BLOCKED: the background updater would install $updated again"
grep -q "$updated" "$BLOCKED" || fail "$BLOCKED does not name $updated: $(cat "$BLOCKED")"
echo "rolled back to $back, $updated is blocked"

# The block must hold: an update right after the rollback does NOT install the version left again (shared-updater >= 2026.12.5-024 reads blocked-versions.json)
# The update refuses and exits non-zero (seen on the CI: "the updater exited with code 1"): the refusal is what is asserted, through its message and the unchanged version
blocked_status=0
blocked_out="$(queue cli update --cli-foreground 2>&1)" || blocked_status=$?
printf '%s\n(exit status %s)\n' "$blocked_out" "$blocked_status"
case "$blocked_out" in *"blocked by a rollback"*) ;; *) fail "queue cli update after the rollback did not say that $updated is blocked by a rollback: $blocked_out" ;; esac
still="$(queue --version)"
[ "$still" = "$OLD" ] || fail "an update after the rollback installed $still: the version rolled back from must stay blocked (expected $OLD)"

# What the user does to take that version anyway (the message of the update says it): remove the block, then the update installs it again
rm -f "$BLOCKED"
queue cli update --cli-foreground
again="$(queue --version)"
[ "$again" != "$OLD" ] || fail "queue cli update after removing the block left $OLD installed"
echo "smoke-update-rollback: ok ($OLD -> $updated -> $OLD, blocked, then $again after the block was removed)"
