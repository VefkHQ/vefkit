# JSON and SARIF output

For scripts, CI jobs and code scanning.

## JSON output

`vefkit archive --format json` and `vefkit scan --format json` print exactly
one JSON document on stdout and no progress lines, so the output can go
straight into `jq` or a script. Errors stay plain text on stderr, and the exit
codes are the same as in text mode. Previews are redacted: the document never
holds a secret value. An unknown `--format` value is a usage error (exit `2`).

```sh
vefkit archive --dry-run --format json | jq '.status'
```

`vefkit archive --format json`:

```json
{
  "status": "blocked",
  "sources": [
    {
      "from": "/Users/you/Documents/notes",
      "to": "notes",
      "missing": false,
      "added": 2,
      "modified": 1,
      "removed": 0,
      "unchanged": 40,
      "excluded": 3
    }
  ],
  "secrets": [
    {
      "file": "/Users/you/Documents/notes/todo.md",
      "line": 12,
      "rule": "github-token",
      "description": "GitHub token",
      "preview": "ghp_******** (40 chars)",
      "archivePath": "notes/todo.md"
    }
  ],
  "allowed": [],
  "unscanned": [{ "file": "notes/logo.png", "reason": "binary" }],
  "disabledRules": [],
  "suppressed": 0,
  "commit": null,
  "pushed": false
}
```

- `status` is `"committed"`, `"no-changes"`, `"dry-run"` or `"blocked"`.
- `sources` has one entry per configured source, with file counts. `missing`
  is `true` when the source folder does not exist. `keptForEmptySource` is the
  number of archived files that were not deleted because the source folder is
  empty, `keptUncommitted` the number that the next run deletes because Git has no
  copy of them yet. Each visited Markdown
  source also has a [session coverage](sessions.md#check-session-coverage) object named
  `coverage`. It contains `candidates`, `withReplies`, `promptOnly`,
  `withoutPrompt`, `skipped`, `skipReasons` (counts by reason), `partial`,
  `retained` and `rewritten` (a count of pages). With `"onSecret": "redact"` a
  source with newly masked pages has `redacted`, a list of `{ "file", "rules" }`
  with the number of values per rule, plus `"wasArchived": true` when the
  archive already held the page with a value in it. Skipped conversions count
  under `coverage.skipped` and are excluded from `sources[].excluded`.
- `secrets` lists every finding. `file` is the source file to fix and
  `archivePath` is where it would land in the archive. `line` is 1-based, and
  `0` when the secret is in a file or folder name (the name is masked) or in a
  `permissions.allow` entry; in the latter case `entry` names the key path. For
  a finding in a ZIP container such as a `.docx`, or in a tar archive, `member`
  names the file inside it and `line` is a line of that file.
- `allowed` lists the files that skipped the scan through `archive.allowSecrets`.
- `unscanned` lists files archived without a readable scan, with the reason.
- `commit` is `{ "hash": "…", "message": "…" }` after a commit and `null`
  otherwise. `pushed` is `true` after a successful `--push`.

`vefkit scan --format json`:

```json
{
  "status": "findings",
  "scanned": 42,
  "skipped": 3,
  "secrets": [
    {
      "file": "notes/todo.md",
      "line": 12,
      "rule": "github-token",
      "description": "GitHub token",
      "preview": "ghp_******** (40 chars)"
    }
  ],
  "unscanned": [{ "file": "backup.gz", "reason": "gzip file not fully checked: larger than the size limit once unpacked" }],
  "notices": [],
  "disabledRules": [],
  "suppressed": 0
}
```

- `status` is `"clean"`, `"findings"`, or `"unchecked"` when nothing was found
  but some files could not be checked (listed in `unscanned`).
- `scanned` and `skipped` are file counts.
- `notices` holds messages about a `.gitignore` that could not be applied.
- `disabledRules`, in both documents, lists the built-in secret rules that the
  config switched off (see [Custom rules and disabled rules](secret-scan.md#custom-rules-and-disabled-rules)).

- `suppressed`, in both documents, is the number of findings dropped by the
  built-in sample filter or `secrets.allowPatterns`. For `archive` it counts
  the final scan of the files that would be committed.

Keys are only added in a minor release; removing or renaming one is a breaking
change. For the lint document see [Lint output](lint.md#lint-output).

## SARIF output

`--format sarif` on `vefkit scan`, `vefkit archive` and `vefkit lint` prints
one [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html)
document, the format that GitHub code scanning and most CI dashboards read.

```sh
vefkit scan . --format sarif > vefkit.sarif
```

- `tool.driver.rules` lists every rule of the run: the secret rules (with
  your custom ones) for `scan` and `archive`, the lint rules for `lint`.
- Each finding is one `result` with `ruleId`, a `level` (`error`, or `warning`
  for lint warnings), a message, the file as a relative URI and the line.
- Each rule has a help text with what to do, and secret rules the tags, precision
  and `security-severity` by which GitHub sorts alerts.
- Files that could not be checked are listed as warnings in
  `invocations[0].toolExecutionNotifications`, which is left out when there are none.
- Paths are relative to the folder the command runs in. For GitHub, run it at the
  top of the repository: `vefkit scan packages/app --format sarif`.
- The secret value never appears: the message holds the redacted preview only.
- `partialFingerprints` is derived from the rule, the path and the line, so a
  second upload of the same finding does not open a second alert.
- Exit codes are the same as in text mode: `1` when there are findings.

A workflow that uploads the report to GitHub code scanning with
[`github/codeql-action/upload-sarif`](https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/uploading-a-sarif-file-to-github):

```yaml
name: vefkit
on: [push, pull_request]

permissions:
  contents: read
  security-events: write

jobs:
  scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22
      - id: scan
        run: npx --yes @vefkhq/vefkit scan . --format sarif > vefkit.sarif
        continue-on-error: true
      - uses: github/codeql-action/upload-sarif@536ab0cf61cdc964bbc218ac93b5274e7c297b2c # v4
        with:
          sarif_file: vefkit.sarif
          category: vefkit
      - if: steps.scan.outcome == 'failure'
        run: exit 1
```

The output is checked against the SARIF 2.1.0 schema in the test suite. The
upload step itself has not been run against a live repository yet, so treat
the workflow as a starting point. Code scanning is free for public
repositories; a private repository needs
[GitHub Code Security](https://docs.github.com/en/get-started/learning-about-github/about-github-advanced-security).
