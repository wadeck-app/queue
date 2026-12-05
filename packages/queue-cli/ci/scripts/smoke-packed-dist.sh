#!/usr/bin/env bash
# Smoke test of the PACKED launcher-less CLI on the machine it runs on (CI: macOS and Linux runners). Nothing is published and the
# real global npm is never touched: the package is `npm pack`ed, installed into a throwaway prefix, and run from there.
# Fails loudly (full output) when the tarball carries a native file (by name or by magic bytes), the installed package declares
# dependencies on platform packages, or a command exits non-zero, prints nothing on stdout, or does not show the version.
# Registry errors on stderr are expected (the registry is a dead loopback port) and are not asserted on.
#
# Usage: bash smoke-packed-dist.sh <packages dir> <cli> <expected version> <platforms>
#   <packages dir>  holds <cli>-cli-dist (the build job's artifact).
#   <platforms>     the same comma list as PLATFORMS of generate-dist-package.sh; the host must be one of them.
#
# Environment variables:
#   SMOKE_VERSION_COMMANDS  ';'-separated command lines whose stdout must show the version (default: "--version"), for example
#                           "--version;cli version". `--help` (any non-empty stdout) is always checked too.
#   COMBINE                 "1" judges stdout and stderr together (a command whose only output, on purpose, is an error line).
set -euo pipefail

USAGE="usage: smoke-packed-dist.sh <packages dir> <cli> <expected version> <platforms>"
PACKAGES_DIR="${1:?$USAGE}"
CLI="${2:?$USAGE}"
VERSION="${3:?$USAGE}"
PLATFORMS="${4:?$USAGE}"
VERSION_COMMANDS="${SMOKE_VERSION_COMMANDS:---version}"

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)  PLATFORM="darwin-arm64" ;;
  Darwin-x86_64) PLATFORM="darwin-x64" ;;
  Linux-x86_64)  PLATFORM="linux-x64" ;;
  *) echo "smoke-packed-dist: unsupported host $(uname -s)-$(uname -m): this script runs on macOS (darwin-arm64, darwin-x64) or Linux (linux-x64)" >&2; exit 1 ;;
esac
case ",$PLATFORMS," in
  *",$PLATFORM,"*) ;;
  *) echo "smoke-packed-dist: host platform $PLATFORM is not in PLATFORMS='$PLATFORMS': run it on a supported runner" >&2; exit 1 ;;
esac

WORK="$(mktemp -d)"
# The CLI may schedule a detached background updater that is still writing into the npm cache when the checks end, so `rm -rf`
# can fail with "Directory not empty" (task run 43522571279: every check passed, the script exited 1 on that alone). A failed
# cleanup of a throwaway directory is a warning, never a failure of the smoke, and never changes the exit code of the checks.
cleanup() {
  local code=$?
  rm -rf "$WORK" 2>/dev/null || { sleep 2; rm -rf "$WORK" 2>/dev/null; } || echo "smoke-packed-dist: warning: could not remove $WORK (a background process of the CLI is still writing there)" >&2
  exit "$code"
}
trap cleanup EXIT
TGZ="$WORK/tgz"
PREFIX="$WORK/prefix"
HOME_DIR="$WORK/home"
UNPACKED="$WORK/unpacked"
mkdir -p "$TGZ" "$PREFIX" "$HOME_DIR/.config" "$UNPACKED"

PKG="${CLI}-cli-dist"
[ -d "$PACKAGES_DIR/$PKG" ] || { echo "smoke-packed-dist: $PACKAGES_DIR/$PKG is missing (artifact incomplete)" >&2; exit 1; }
(cd "$PACKAGES_DIR/$PKG" && npm pack --silent --pack-destination "$TGZ" >/dev/null)

failures=0
shopt -s nullglob
tarballs=("$TGZ"/*.tgz)
[ "${#tarballs[@]}" -eq 1 ] || { echo "smoke-packed-dist: expected one tarball in $TGZ, found ${#tarballs[@]}" >&2; exit 1; }
TARBALL="${tarballs[0]}"

echo "--- tarball entries (mode, size, name)"
tar -tvzf "$TARBALL"

# No native file in the package: by name, then by the first bytes of EVERY file (PE "MZ", ELF, Mach-O / fat binaries), so a
# renamed binary is caught too.
by_name="$(tar -tzf "$TARBALL" | grep -E '\.(exe|node|dll|dylib|so|a|lib)$' || true)"
if [ -n "$by_name" ]; then
  failures=$((failures + 1))
  echo "FAIL the tarball carries a native file (by name): $by_name" >&2
fi
tar -xzf "$TARBALL" -C "$UNPACKED"
while IFS= read -r -d '' f; do
  magic="$(head -c 4 "$f" | od -An -tx1 | tr -d ' \n')"
  case "$magic" in
    4d5a??00|7f454c46|feedface|feedfacf|cefaedfe|cffaedfe|cafebabe|bebafeca)
      failures=$((failures + 1))
      echo "FAIL the tarball carries a native file (magic bytes $magic): ${f#"$UNPACKED"/}" >&2
      ;;
  esac
done < <(find "$UNPACKED" -type f -print0)

# Throwaway npm and home: no real config, no real registry (the background updater of the CLI must not find one either).
export HOME="$HOME_DIR" XDG_CONFIG_HOME="$HOME_DIR/.config" USERPROFILE="$HOME_DIR"
export NPM_CONFIG_PREFIX="$PREFIX" NPM_CONFIG_CACHE="$WORK/npm-cache" NPM_CONFIG_USERCONFIG="$WORK/npmrc"
export NPM_CONFIG_REGISTRY="http://127.0.0.1:9/"
printf 'registry=http://127.0.0.1:9/\n@wadeck-app:registry=http://127.0.0.1:9/\nfetch-retries=0\nfetch-timeout=3000\n' > "$WORK/npmrc"
# Away from the repository: a project .npmrc there could name the real registry.
cd "$WORK"

npm install -g --prefix "$PREFIX" --no-audit --no-fund "$TARBALL"

BIN="$PREFIX/bin/$CLI"
[ -e "$BIN" ] || { echo "smoke-packed-dist: $BIN was not created by the install" >&2; exit 1; }
[ -x "$BIN" ] || { echo "smoke-packed-dist: $BIN is not executable after the install" >&2; exit 1; }
INSTALLED_JSON="$(find "$PREFIX/lib/node_modules" -maxdepth 3 -name package.json -path "*/${CLI}-cli/package.json" | head -n 1)"
[ -n "$INSTALLED_JSON" ] && [ -f "$INSTALLED_JSON" ] || { echo "smoke-packed-dist: the installed package.json of ${CLI}-cli was not found under $PREFIX/lib/node_modules" >&2; exit 1; }
if grep -qE '"(optionalDependencies|dependencies)"' "$INSTALLED_JSON"; then
  failures=$((failures + 1))
  echo "FAIL $INSTALLED_JSON declares dependencies (a launcher-less CLI is one self-contained package):" >&2
  grep -nE '"(optionalDependencies|dependencies)"' -A5 "$INSTALLED_JSON" >&2 || true
fi

# check <label> <output must contain (may be empty)> <args...>
check() {
  local label="$1" needle="$2"
  shift 2
  local out err code
  err="$WORK/stderr"
  set +e
  out="$("$BIN" "$@" 2> "$err")"
  code=$?
  set -e
  if [ "${COMBINE:-0}" = "1" ]; then out="$out$(cat "$err")"; fi
  if [ "$code" -ne 0 ] || [ -z "$out" ] || { [ -n "$needle" ] && [[ "$out" != *"$needle"* ]]; }; then
    failures=$((failures + 1))
    echo "FAIL [$label] $CLI $* -> exit $code, output (${#out} chars):" >&2
    echo "$out" >&2
    echo "--- stderr:" >&2
    cat "$err" >&2
  else
    echo "ok   [$label] $CLI $* -> exit 0, ${#out} chars"
  fi
}

IFS=';' read -ra VERSION_LIST <<< "$VERSION_COMMANDS"
for line in "${VERSION_LIST[@]}"; do
  # word splitting of one command line is intended (arguments of the CLI, no quoting inside)
  # shellcheck disable=SC2086
  check "version" "$VERSION" $line
done
check "help" "" --help

if [ "$failures" -ne 0 ]; then
  echo "smoke-packed-dist: $failures check(s) failed" >&2
  exit 1
fi
echo "smoke-packed-dist: all checks passed on $(uname -s)-$(uname -m) (version $VERSION)"
