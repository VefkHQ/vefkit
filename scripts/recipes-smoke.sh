#!/bin/bash
# Runs one scheduling recipe from docs/recipes.md the way a reader would: it
# installs the recipe text itself (with the schedule changed to "every minute"
# and PATH set for this machine), then waits for the scheduler to run
# `vefkit archive --push`, once on a clean source and once on a source with a
# fake secret.
#
#   bash scripts/recipes-smoke.sh <cron|launchd|systemd>     (needs `npm run build` first)
#
# It installs a real crontab, LaunchAgent or systemd user timer and a global
# npm package, so it only runs on a CI machine that is thrown away afterwards.
set -euo pipefail

MODE=${1:?usage: recipes-smoke.sh <cron|launchd|systemd>}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
fail() { echo "recipes-smoke: $*" >&2; exit 1; }
[ "${CI:-}" = true ] && [ "${GITHUB_ACTIONS:-}" = true ] || fail "this changes the machine's scheduler; it only runs in GitHub Actions"
[ -f "$ROOT/dist/cli.js" ] || fail "dist/cli.js is missing; run \"npm run build\" first"

# the recipe text: the fenced block that follows <!-- recipe:NAME --> in docs/recipes.md
block() {
  awk -v marker="<!-- recipe:$1 -->" '
    $0 == marker { found = 1; next }
    found && /^```/ { if (inside) exit; inside = 1; next }
    found && inside { print }
  ' "$ROOT/docs/recipes.md"
}
# wait_for <seconds> <command...>: poll until the command succeeds
wait_for() {
  local left=$1; shift
  until "$@"; do
    left=$((left - 5)); [ "$left" -gt 0 ] || return 1
    sleep 5
  done
}

# vefkit as a reader has it: installed globally from the package
PACK=$(mktemp -d)
(cd "$ROOT" && npm pack --silent --ignore-scripts --pack-destination "$PACK" >/dev/null)
npm install --global --silent --no-audit --no-fund "$PACK"/*.tgz
RECIPE_PATH="$(dirname "$(command -v vefkit)"):$(dirname "$(command -v node)"):/usr/local/bin:/usr/bin:/bin"

# the archive repo of the recipes, ~/archive, with a private "remote" next to it
git config --global user.name "Recipe Test"
git config --global user.email "recipe-test@example.invalid"
git config --global init.defaultBranch main
mkdir -p "$HOME/archive" "$HOME/notes"
git init -q --bare "$HOME/remote.git"
git -C "$HOME/archive" init -q
printf '{ "archive": { "sources": [{ "from": "~/notes", "to": "notes" }] } }\n' > "$HOME/archive/vefkit.config.json"
git -C "$HOME/archive" add vefkit.config.json
git -C "$HOME/archive" commit -q -m "archive: add the config"
git -C "$HOME/archive" remote add origin "$HOME/remote.git"
git -C "$HOME/archive" push -q -u origin main
echo "A note." > "$HOME/notes/a.md"

case "$MODE" in
  cron)
    LOG="$HOME/.vefkit-archive.log"
    RECIPE=$(block cron)
    [ "$(printf '%s\n' "$RECIPE" | grep -c .)" = 2 ] || fail "the cron recipe is not two lines"
    # the documented "|| your-command" is added here, to prove that it runs on a blocked scan
    printf '%s\n' "$RECIPE" \
      | sed -e "s|^PATH=.*|PATH=$RECIPE_PATH|" -e 's|^17 9 \* \* \* |* * * * * |' -e '2s|$| \|\| touch "$HOME/vefkit-archive-failed"|' > "$PACK/crontab"
    grep -q '^\* \* \* \* \* cd ' "$PACK/crontab" || fail "the cron schedule line changed; update this script"
    crontab "$PACK/crontab"
    if [ "$(uname)" = Linux ]; then sudo systemctl start cron 2>/dev/null || sudo service cron start; fi
    show_log() { cat "$LOG" 2>/dev/null || true; }
    switch_off() { crontab -r; }
    ;;
  launchd)
    LOG="$HOME/Library/Logs/vefkit-archive.log"
    PLIST="$HOME/Library/LaunchAgents/local.vefkit.archive.plist"
    mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
    # an empty StartCalendarInterval means every minute
    block launchd \
      | sed -e "s|<string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>|<string>$RECIPE_PATH</string>|" \
            -e '/<key>Hour<\/key>/d' -e '/<integer>9<\/integer>/d' -e '/<key>Minute<\/key>/d' -e '/<integer>17<\/integer>/d' > "$PLIST"
    plutil -lint "$PLIST"
    grep -q "$RECIPE_PATH" "$PLIST" || fail "the launchd PATH line changed; update this script"
    ! grep -q '<integer>' "$PLIST" || fail "the launchd schedule changed; update this script"
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    show_log() { cat "$LOG" 2>/dev/null || true; }
    switch_off() { launchctl bootout "gui/$(id -u)/local.vefkit.archive"; }
    ;;
  systemd)
    UNITS="$HOME/.config/systemd/user"
    mkdir -p "$UNITS"
    block systemd-service | sed "s|^Environment=PATH=.*|Environment=PATH=$RECIPE_PATH|" > "$UNITS/vefkit-archive.service"
    block systemd-timer | sed 's|^OnCalendar=.*|OnCalendar=*:*:00|' > "$UNITS/vefkit-archive.timer"
    grep -q "^Environment=PATH=$RECIPE_PATH$" "$UNITS/vefkit-archive.service" || fail "the service PATH line changed; update this script"
    grep -q '^OnCalendar=\*:\*:00$' "$UNITS/vefkit-archive.timer" || fail "the timer schedule line changed; update this script"
    sudo loginctl enable-linger "$(id -un)"
    export XDG_RUNTIME_DIR="/run/user/$(id -u)"
    wait_for 30 test -S "$XDG_RUNTIME_DIR/systemd/private" || fail "the systemd user manager did not start"
    systemd-analyze --user verify "$UNITS/vefkit-archive.service" "$UNITS/vefkit-archive.timer"
    systemctl --user daemon-reload
    systemctl --user enable --now vefkit-archive.timer
    show_log() { journalctl --user -u vefkit-archive.service --no-pager -o cat 2>/dev/null || true; }
    switch_off() { systemctl --user disable --now vefkit-archive.timer; }
    ;;
  *) fail "unknown recipe \"$MODE\"" ;;
esac

remote_log() { git --git-dir "$HOME/remote.git" log --format=%s main; }
pushed() { remote_log | grep -q '^notes: sync 1 file'; }
blocked() { show_log | grep -q 'Secret scan blocked the commit'; }

echo "== waiting for the scheduler to run the recipe ($MODE on $(uname -sr))"
wait_for 240 pushed || { show_log; fail "no scheduled run pushed a commit within four minutes"; }
show_log | grep -E '^✓ (commit|pushed)' || { show_log; fail "the log has no commit line"; }
COMMITS=$(remote_log | grep -c .)

# a fake token, put together here so that no file in the repo contains one
TOKEN="ghp_$(printf 'aB3d%.0s' 1 2 3 4 5 6 7 8 9)"
echo "token: $TOKEN" > "$HOME/notes/leak.md"
echo "== waiting for a run that the secret scan blocks"
wait_for 240 blocked || { show_log; fail "no scheduled run reported the blocked scan within four minutes"; }
show_log | grep -E 'Secret scan blocked|github-token' | head -3
! show_log | grep -q "$TOKEN" || fail "the log contains the secret value"
[ "$(remote_log | grep -c .)" = "$COMMITS" ] || fail "a blocked run pushed a commit"
[ ! -e "$HOME/archive/notes/leak.md" ] || fail "a blocked run copied the file"
case "$MODE" in
  cron) wait_for 90 test -e "$HOME/vefkit-archive-failed" || fail "the || command did not run after a blocked scan" ;;
  systemd) systemctl --user --failed --no-legend | grep -q vefkit-archive.service || fail "systemd does not list the unit as failed" ;;
esac

switch_off
echo "recipes-smoke: $MODE ok"
