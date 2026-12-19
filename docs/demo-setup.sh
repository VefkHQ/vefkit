#!/bin/sh
# Builds the throwaway folder that docs/demo.tape records in.
# Everything in it is fake, including the token. Run from the repo root after `npm run build`:
#   sh docs/demo-setup.sh && vhs docs/demo.tape
set -eu

REPO=$(cd "$(dirname "$0")/.." && pwd)
DEMO=${DEMO_HOME:-/tmp/vefkit-demo}

rm -rf "$DEMO"
mkdir -p "$DEMO/sessions" "$DEMO/exports" "$DEMO/my-archive" "$DEMO/bin"

# `vefkit` in the recording is the current build, not a published version
printf '#!/bin/sh\nexec node "%s/dist/cli.js" "$@"\n' "$REPO" > "$DEMO/bin/vefkit"
chmod +x "$DEMO/bin/vefkit"

# `fix <file>` deletes the line that holds the fake token
printf '#!/bin/sh\ngrep -v "ghp_" "$1" > "$1.tmp" && mv "$1.tmp" "$1"\n' > "$DEMO/bin/fix"
chmod +x "$DEMO/bin/fix"

printf '# Logo brief\n\nThree directions, pick one by Friday.\n' > "$DEMO/sessions/2026-12-01-logo-brief.md"
printf '# Landing page\n\nPlan, prompts and the final copy.\n' > "$DEMO/sessions/2026-12-03-landing-page.md"
# a token-shaped string built from a repeated pattern; it was never a real credential
FAKE="ghp""_$(printf 'aB3dE6gH9%.0s' 1 2 3 4)"
printf '# Deploy notes\n\ncurl -H "Authorization: token %s" https://api.github.com/user\n\nThen check the status page.\n' "$FAKE" > "$DEMO/sessions/deploy.md"

printf '# Research\n\nSources and quotes.\n' > "$DEMO/exports/research.md"
printf '# Prompt library\n' > "$DEMO/exports/prompts.md"
printf '# Draft\n' > "$DEMO/exports/draft.md"

git -C "$DEMO/my-archive" init -q -b main
git -C "$DEMO/my-archive" config user.name "you"
git -C "$DEMO/my-archive" config user.email "you@example.com"
git -C "$DEMO/my-archive" commit -q --allow-empty -m "init"

echo "demo folder ready: $DEMO"
