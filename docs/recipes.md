# Recipes

Copy-paste setups that run `vefkit archive` for you: [every day](#run-every-day)
or [after every Claude Code session](#run-after-every-claude-code-session).
They assume the archive repo is `~/archive`; change that one path if yours is
elsewhere.

## Run every day

Four ways to run `vefkit archive --quiet --push` once a day. All four were
run on GitHub-hosted machines (cron and the systemd timer on Ubuntu 24.04,
cron and launchd on macOS 15, Task Scheduler on Windows Server 2025). The
[Recipes workflow](../.github/workflows/recipes.yml) runs the first three again
whenever this page changes.

Before you pick one:

- **`PATH`.** A scheduler starts with a short `PATH`, and `vefkit` needs both
  itself and `node` on it. Run `dirname "$(command -v vefkit)"` and
  `dirname "$(command -v node)"` and put what they print at the front of the
  `PATH` in the recipe.
- **`--quiet`** keeps the commit and push lines, session rewrite warnings
  with the affected paths, and the secret report of a blocked run.
- **`--push`** runs a plain `git push` with the credentials git already has on
  this machine (an SSH key or a credential helper). No recipe stores a token.
  Push once by hand first (`git push -u origin main`) so the branch has an
  upstream. Leave `--push` out to commit locally only.

### cron (Linux and macOS)

Run `crontab -e` and add:

<!-- recipe:cron -->
```crontab
PATH=/usr/local/bin:/usr/bin:/bin
17 9 * * * cd "$HOME/archive" && vefkit archive --quiet --push >> "$HOME/.vefkit-archive.log" 2>&1
```

It runs at 09:17 every day and appends to `~/.vefkit-archive.log`. To switch it
off, run `crontab -e` again and delete the two lines.

### launchd (macOS)

Save this as `~/Library/LaunchAgents/local.vefkit.archive.plist`:

<!-- recipe:launchd -->
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>local.vefkit.archive</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/sh</string>
    <string>-c</string>
    <string>cd "$HOME/archive" &amp;&amp; vefkit archive --quiet --push >> "$HOME/Library/Logs/vefkit-archive.log" 2>&amp;1</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>9</integer>
    <key>Minute</key>
    <integer>17</integer>
  </dict>
</dict>
</plist>
```

Then load it:

```bash
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.vefkit.archive.plist
```

It runs at 09:17 every day, or when the Mac next wakes if it was asleep, and
appends to `~/Library/Logs/vefkit-archive.log`. To switch it off:

```bash
launchctl bootout gui/$(id -u)/local.vefkit.archive
```

### systemd user timer (Linux)

Save this as `~/.config/systemd/user/vefkit-archive.service`:

<!-- recipe:systemd-service -->
```ini
[Unit]
Description=vefkit archive

[Service]
Type=oneshot
WorkingDirectory=%h/archive
Environment=PATH=/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/env vefkit archive --quiet --push
```

and this as `~/.config/systemd/user/vefkit-archive.timer`:

<!-- recipe:systemd-timer -->
```ini
[Unit]
Description=Run vefkit archive every day

[Timer]
OnCalendar=*-*-* 09:17:00
Persistent=true

[Install]
WantedBy=timers.target
```

Then start the timer:

```bash
systemctl --user daemon-reload
systemctl --user enable --now vefkit-archive.timer
```

Read the output with `journalctl --user -u vefkit-archive.service`. A user
timer runs only while you are logged in; `loginctl enable-linger` keeps it
running after you log out. To switch it off:

```bash
systemctl --user disable --now vefkit-archive.timer
```

### Task Scheduler (Windows)

Run this in Command Prompt (`cmd`, not PowerShell), as yourself:

<!-- recipe:schtasks -->
```bat
schtasks /create /sc daily /st 09:17 /tn "vefkit archive" /tr "cmd /c cd /d \"%USERPROFILE%\archive\" && vefkit archive --quiet --push >> \"%USERPROFILE%\vefkit-archive.log\" 2>&1"
```

It runs at 09:17 every day and appends to `vefkit-archive.log` in your user
folder. The task runs as you, only while you are signed in, and asks for no
password. It gets the `PATH` of your Windows environment variables, not the one
of an open terminal: `npm install --global` puts `vefkit` in `%APPDATA%\npm`,
which the Node.js installer adds to your user `PATH`. If `where vefkit` and
`where node` find both in a new Command Prompt window, the task finds them too.
`--push` uses the credentials git already has, such as Git Credential Manager.

To see when it last ran and its exit code (`Last Result`; `0` is success), to
run it once now, and to switch it off:

```bat
schtasks /query /tn "vefkit archive" /v /fo list
schtasks /run /tn "vefkit archive"
schtasks /delete /tn "vefkit archive" /f
```

### When the secret scan blocks a run

The run exits with code `1` and copies, commits and pushes nothing. The log
gets the same report you would see in a terminal: the file, the line and the
rule, never the value.

```text
✗ Secret scan blocked the commit: 1 finding in 1 file.
```

Every later run is blocked the same way until you remove the secret from the
source file or mark the line with `vefkit-allow`; see
[The secret scan](../README.md#the-secret-scan). Nothing is lost meanwhile: the
source folders are never changed.

To find out without reading the log:

- **systemd** marks the unit as failed: `systemctl --user --failed` lists it.
- **cron and launchd**: add `|| your-command` at the end of the command line,
  after the redirect. It runs when `vefkit` exits with anything but `0`.
- **Task Scheduler** shows `1` as the `Last Result` of
  `schtasks /query /tn "vefkit archive" /v /fo list`.

## Run after every Claude Code session

Claude Code runs [hooks](https://code.claude.com/docs/en/hooks) at fixed
points of a session. A `SessionEnd` hook can run `vefkit archive` each time a
session ends, so the archive is up to date without anyone remembering it.

Add this to `~/.claude/settings.json` (all your projects) or to a project's
`.claude/settings.json`. If the file already has a `hooks` object, add the
`SessionEnd` entry to it.

<!-- recipe:claude-code -->
```json
{
  "hooks": {
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "(cd \"$HOME/archive\" && vefkit archive --quiet >> \"$HOME/.vefkit-archive.log\" 2>&1) > /dev/null 2>&1 &"
          }
        ]
      }
    ]
  }
}
```

After the next session ends, `~/.vefkit-archive.log` has a new line:

```text
✓ commit 747df40  notes: sync 1 file (+1 ~0 -0)
```

To look before anything is committed, use `vefkit archive --dry-run` in place
of `vefkit archive --quiet` for a few sessions. The log then lists what would
change and nothing is written.

Why the command looks like this:

- **`( … ) > /dev/null 2>&1 &`** starts the archive in the background. Claude
  Code gives a session-end hook very little time (1.5 seconds by default,
  according to the hooks reference) and stops it after that. In our run a
  command that took four seconds was cut off, and the same command started in
  the background finished.
- **No `--push`.** A push sends your files to another machine with nobody
  watching, and a `git push` that asks for a password would wait forever in
  the background. Add `--push` yourself once the remote is private and git can
  push without asking; it uses the credentials git already has, and the
  recipe stores none.
- **If the log says `vefkit: command not found`**, replace `vefkit` with the
  full path that `command -v vefkit` prints.

When the secret scan blocks a run, the session ends as usual: a `SessionEnd`
hook cannot stop or fail a session. Nothing is copied or committed, and the
report (file, line and rule, never the value) is in `~/.vefkit-archive.log`.
Every later run is blocked too until the source file is fixed.

To switch it off, delete the `SessionEnd` entry from the settings file.

Run on macOS 26.2 with Claude Code 2.1.354, in non-interactive sessions
(`claude -p`) with the hook in a project's `.claude/settings.json`: a clean
run, a dry run, and a run blocked by a fake token.
