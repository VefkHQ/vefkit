#!/bin/sh
# Installs the packed tarball into an empty folder and runs it, to prove that
# vefkit installs wherever Node runs and pulls in no other package.
#
#   sh scripts/install-smoke.sh [install|npx]     (needs `npm run build` first)
#
# POSIX shell; needs node, npm and git. Works in a temporary folder with its
# own HOME.
set -eu

MODE=${1:-install}
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
fail() { echo "install-smoke: $*" >&2; exit 1; }
[ -f "$ROOT/dist/cli.js" ] || fail "dist/cli.js is missing; run \"npm run build\" first"

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT INT TERM
mkdir "$WORK/home" "$WORK/pack" "$WORK/project" "$WORK/archive"
export HOME="$WORK/home"
export GIT_CONFIG_GLOBAL="$WORK/home/gitconfig" GIT_CONFIG_NOSYSTEM=1
export npm_config_cache="$WORK/npm-cache" npm_config_update_notifier=false

(cd "$ROOT" && npm pack --silent --ignore-scripts --pack-destination "$WORK/pack" >/dev/null)
TARBALL=$(ls "$WORK/pack"/*.tgz)
VERSION=$(node -p 'require(process.argv[1]).version' "$ROOT/package.json")

# the fixture: an archive repo with a config, and one note next to it
cp "$ROOT/test/fixtures/install-smoke/vefkit.config.json" "$WORK/archive/"
cp -R "$ROOT/test/fixtures/install-smoke/notes" "$WORK/notes"
git -C "$WORK/archive" init -q

case "$MODE" in
  install)
    cd "$WORK/project"
    npm init -y >/dev/null
    npm install --silent --no-audit --no-fund "$TARBALL"
    # zero dependencies: the tree is this project and vefkit, nothing else
    TREE=$(npm ls --all --parseable)
    COUNT=$(printf '%s\n' "$TREE" | grep -c .)
    [ "$COUNT" = 2 ] || { printf '%s\n' "$TREE" >&2; fail "the install pulled in other packages ($COUNT entries, expected 2)"; }
    run() { "$WORK/project/node_modules/.bin/vefkit" "$@"; }
    ;;
  npx)
    cd "$WORK/project"
    run() { npx --yes --package "$TARBALL" vefkit "$@"; }
    ;;
  *) fail "unknown mode \"$MODE\" (install or npx)" ;;
esac

GOT=$(run --version)
[ "$GOT" = "$VERSION" ] || fail "vefkit --version printed \"$GOT\", expected \"$VERSION\""
cd "$WORK/archive"
OUT=$(run archive --dry-run)
printf '%s\n' "$OUT"
printf '%s\n' "$OUT" | grep -q "notes/hello.md" || fail "the dry run did not plan notes/hello.md"
printf '%s\n' "$OUT" | grep -q "1 change would be committed" || fail "the dry run did not finish"
echo "install-smoke ($MODE): ok, vefkit $GOT on node $(node --version)"
