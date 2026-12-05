#!/usr/bin/env bash
# Pre-publish guard of the ONE package of a launcher-less CLI. Runs on any build runner (no install, no network, no platform
# restriction), right after the bundles are copied and the version is stamped, BEFORE the artifact is uploaded or published.
# Complements smoke-packed-dist.sh (which installs the packed tarball on macOS/Linux): this one is the cheap gate that every repo
# can call in its build job.
#
# Fails loudly (every failure listed, then exit 1) when:
#   - the tarball holds a native file, by name (.exe .node .dll .dylib .so .a .lib) or by the first bytes of ANY file (PE "MZ",
#     ELF, Mach-O, fat binary), so a renamed binary is caught too;
#   - package.json has the placeholder version 0.0.0*, or a version other than the expected one;
#   - package.json declares optionalDependencies (a platform package), or dependencies (unless ALLOW_DEPENDENCIES=1);
#   - `node <package>/bin/<cli>.js --version` (the shim that ships, running the stamped bundle) does not print exactly the
#     expected version.
#
# Usage: bash verify-dist-package.sh <package dir> <cli> <expected version>
#   <package dir>  the generated directory, for example packages/queue-cli-dist.
#
# Environment variables:
#   ALLOW_DEPENDENCIES  "1": a CLI that really has runtime dependencies (default: none allowed, the bundle inlines everything).
#   VERIFY_VERSION_ARGS the arguments printing the version (default: "--version").
set -euo pipefail

USAGE="usage: verify-dist-package.sh <package dir> <cli> <expected version>"
PKG_DIR="${1:?$USAGE}"
CLI="${2:?$USAGE}"
EXPECTED="${3:?$USAGE}"
VERSION_ARGS="${VERIFY_VERSION_ARGS:---version}"

[ -d "$PKG_DIR" ] || { echo "verify-dist-package: $PKG_DIR is not a directory" >&2; exit 1; }
[ -f "$PKG_DIR/package.json" ] || { echo "verify-dist-package: $PKG_DIR/package.json is missing" >&2; exit 1; }
case "$EXPECTED" in
  ''|0.0.0*) echo "verify-dist-package: the expected version '$EXPECTED' is empty or the 0.0.0 placeholder: the version to publish was not computed" >&2; exit 1 ;;
esac

WORK="$(mktemp -d)"
cleanup() {
  local code=$?
  rm -rf "$WORK" 2>/dev/null || echo "verify-dist-package: warning: could not remove $WORK" >&2
  exit "$code"
}
trap cleanup EXIT
mkdir -p "$WORK/tgz" "$WORK/unpacked" "$WORK/home/.config"

failures=0
fail() {
  failures=$((failures + 1))
  echo "FAIL $*" >&2
}

(cd "$PKG_DIR" && npm pack --silent --pack-destination "$WORK/tgz" >/dev/null)
shopt -s nullglob
tarballs=("$WORK"/tgz/*.tgz)
[ "${#tarballs[@]}" -eq 1 ] || { echo "verify-dist-package: expected one tarball, found ${#tarballs[@]}" >&2; exit 1; }
TARBALL="${tarballs[0]}"

echo "--- tarball entries (mode, size, name)"
tar -tvzf "$TARBALL"

by_name="$(tar -tzf "$TARBALL" | grep -E '\.(exe|node|dll|dylib|so|a|lib)$' || true)"
[ -z "$by_name" ] || fail "the tarball carries a native file (by name): $by_name"
tar -xzf "$TARBALL" -C "$WORK/unpacked"
while IFS= read -r -d '' f; do
  magic="$(head -c 4 "$f" | od -An -tx1 | tr -d ' \n')"
  case "$magic" in
    4d5a??00|7f454c46|feedface|feedfacf|cefaedfe|cffaedfe|cafebabe|bebafeca)
      fail "the tarball carries a native file (magic bytes $magic): ${f#"$WORK/unpacked"/}" ;;
  esac
done < <(find "$WORK/unpacked" -type f -print0)

PKG_JSON="$WORK/unpacked/package/package.json"
[ -f "$PKG_JSON" ] || { echo "verify-dist-package: the tarball has no package/package.json" >&2; exit 1; }
actual_version="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$PKG_JSON" | head -n 1)"
case "$actual_version" in
  0.0.0*) fail "package.json still has the placeholder version '$actual_version' (the version was not stamped)" ;;
esac
[ "$actual_version" = "$EXPECTED" ] || fail "package.json version is '$actual_version', expected '$EXPECTED'"
if grep -q '"optionalDependencies"' "$PKG_JSON"; then
  fail "package.json declares optionalDependencies (a platform package): a launcher-less CLI is one self-contained package"
fi
if [ "${ALLOW_DEPENDENCIES:-0}" != "1" ] && grep -q '"dependencies"' "$PKG_JSON"; then
  fail "package.json declares dependencies (set ALLOW_DEPENDENCIES=1 if the CLI really has runtime dependencies)"
fi

# Run what will be published: the shim must start the stamped bundle and print exactly the version. The bundle may schedule a
# background update after a command: a throwaway home keeps it away from the real config, and the registry is a dead loopback port.
SHIM="$PKG_DIR/bin/${CLI}.js"
if [ -f "$SHIM" ]; then
  # word splitting of the version arguments is intended
  # shellcheck disable=SC2086
  printed="$(HOME="$WORK/home" USERPROFILE="$WORK/home" XDG_CONFIG_HOME="$WORK/home/.config" NPM_CONFIG_REGISTRY="http://127.0.0.1:9/" \
    node "$SHIM" $VERSION_ARGS 2>"$WORK/stderr")" || { fail "node $SHIM $VERSION_ARGS exited non-zero: $(cat "$WORK/stderr")"; printed=""; }
  [ "$printed" = "$EXPECTED" ] || fail "bin/${CLI}.js $VERSION_ARGS printed '$printed', expected '$EXPECTED'"
else
  fail "the shim $SHIM is missing"
fi

if [ "$failures" -ne 0 ]; then
  echo "verify-dist-package: $failures check(s) failed" >&2
  exit 1
fi
echo "verify-dist-package: ok ($CLI $EXPECTED: no native file, version stamped, no dependencies, the shim prints the version)"
