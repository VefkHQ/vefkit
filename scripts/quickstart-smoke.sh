#!/bin/sh
# Does what the README quickstart says, against the packed tarball, so a wrong
# install line or a renamed command is caught before a user meets it.
#
#   sh scripts/quickstart-smoke.sh                 the whole run (needs `npm run build` first)
#   sh scripts/quickstart-smoke.sh --readme-only   only the README checks
#
# POSIX shell, no dependencies beyond node, npm and git. Everything happens in
# a temporary folder with its own HOME; your home directory and git config are
# not read or written.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
README=${QUICKSTART_README:-$ROOT/README.md}
fail() { echo "quickstart-smoke: $*" >&2; exit 1; }

# --- 1. The README agrees with package.json and with the commands that exist ---
NAME=$(node -p 'require(process.argv[1]).name' "$ROOT/package.json")
# the first fenced block after the quickstart heading
BLOCK=$(awk '/^## 30-second quickstart/ { on = 1; next } on && /^```/ { fence++; next } on && fence == 1 { print } fence == 2 { exit }' "$README")
[ -n "$BLOCK" ] || fail "no code block under \"## 30-second quickstart\" in $README"
INSTALL=$(printf '%s\n' "$BLOCK" | grep -E '^npm (install|i) ' | head -n 1 || true)
[ -n "$INSTALL" ] || fail "the quickstart has no \"npm install\" line"
case " $INSTALL " in
  *" $NAME "*) ;;
  *) fail "the install line is \"$INSTALL\" but package.json names the package \"$NAME\"" ;;
esac
COMMANDS=$(printf '%s\n' "$BLOCK" | sed -n 's/^vefkit \([a-z][a-z-]*\).*/\1/p' | sort -u)
[ -n "$COMMANDS" ] || fail "the quickstart runs no vefkit command"
for command in $COMMANDS; do
  [ -f "$ROOT/src/commands/$command.ts" ] || fail "the quickstart runs \"vefkit $command\", which is not a command (no src/commands/$command.ts)"
done
echo "README: install line names $NAME; commands:" $COMMANDS
[ "${1:-}" = "--readme-only" ] && exit 0

# --- 2. Install the tarball into an empty project ---
[ -f "$ROOT/dist/cli.js" ] || fail "dist/cli.js is missing; run \"npm run build\" first"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT INT TERM
mkdir "$WORK/home" "$WORK/pack" "$WORK/project"
export HOME="$WORK/home"
export GIT_CONFIG_GLOBAL="$WORK/home/gitconfig" GIT_CONFIG_NOSYSTEM=1
export npm_config_cache="$WORK/npm-cache" npm_config_update_notifier=false

(cd "$ROOT" && npm pack --silent --ignore-scripts --pack-destination "$WORK/pack" >/dev/null)
TARBALL=$(ls "$WORK/pack"/*.tgz)
(cd "$WORK/project" && npm init -y >/dev/null && npm install --silent --no-audit --no-fund "$TARBALL")
# the installed binary, not dist/ from the checkout
VEFKIT="$WORK/project/node_modules/.bin/vefkit"
[ -x "$VEFKIT" ] || fail "the tarball did not install a vefkit binary"
for command in $COMMANDS; do
  "$VEFKIT" "$command" --help >/dev/null || fail "the installed vefkit has no \"$command\" command"
done
echo "installed $("$VEFKIT" --version) from $(basename "$TARBALL")"

# --- 3. The quickstart itself ---
EXPORTS="$HOME/Documents/claude-exports"
mkdir -p "$EXPORTS"
printf '# Logo brief\n\nNotes from the session.\n' > "$EXPORTS/2026-12-01-logo-brief.md"

mkdir "$WORK/my-archive"
cd "$WORK/my-archive"
git init -q
# an identity for this temporary repository only
git config user.name "quickstart smoke"
git config user.email "smoke@vefkit.invalid"

"$VEFKIT" init "$EXPORTS"
"$VEFKIT" archive --dry-run
[ -z "$(git rev-list --all 2>/dev/null)" ] || fail "the dry run made a commit"
"$VEFKIT" archive
[ "$(git rev-list --count HEAD)" = 1 ] || fail "expected one commit after the first archive run"
git ls-files --error-unmatch claude-exports/2026-12-01-logo-brief.md >/dev/null 2>&1 ||
  fail "the fixture file is not in the commit"

# --- 4. A secret blocks the run ---
# a fake token, assembled here so no token-shaped text sits in the repository
TOKEN="ghp"; TOKEN="${TOKEN}_"; i=0
while [ "$i" -lt 9 ]; do TOKEN="${TOKEN}aB3d"; i=$((i + 1)); done
printf 'deploy token: %s\n' "$TOKEN" > "$EXPORTS/deploy-notes.md"
set +e
"$VEFKIT" archive > "$WORK/blocked.log" 2>&1
STATUS=$?
set -e
[ "$STATUS" = 1 ] || { cat "$WORK/blocked.log"; fail "a file with a token should exit 1, got $STATUS"; }
grep -q "github-token" "$WORK/blocked.log" || fail "the blocked run did not name the rule"
if grep -q "$TOKEN" "$WORK/blocked.log"; then fail "the blocked run printed the token"; fi
[ "$(git rev-list --count HEAD)" = 1 ] || fail "a blocked run must not commit"
[ ! -e claude-exports/deploy-notes.md ] || fail "a blocked run must not copy the file"

echo "quickstart-smoke: ok"
