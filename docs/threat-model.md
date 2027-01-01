# Threat model

vefkit copies AI session logs and notes into a git repo. This page says what
that protects, what it assumes and what it does not catch. The README calls the
secret scan "a safety net, not a guarantee"; this is the longer version. Every
claim links to the code that does it and to a test that checks it.

## What vefkit protects

- **The archive repo and its history** from receiving a secret that vefkit
  recognises, through `vefkit archive` (the scan is described in
  [The secret scan](../README.md#the-secret-scan)).
- **The source folders** from being changed. `archive` reads them and writes
  only to the archive repo ([`walkSource`](../src/archive/sync.ts#L72),
  [`applyPlan`](../src/archive/sync.ts#L384)). Test: ["copies, respects excludes
  and commits"](../test/archive.test.ts#L92) checks that sources are untouched,
  and ["normalises archived file modes"](../test/archive.test.ts#L237) checks
  that a source file keeps its mode.

## What it assumes

- The machine and the user account are trusted. vefkit does not defend against
  other software running as you.
- `git` on your `PATH` is the real git; vefkit runs it for staging, committing
  and pushing ([`src/archive/git.ts`](../src/archive/git.ts)).
- The config file was written by you.

## Threats it handles

| Threat | Mechanism and code | Test |
| --- | --- | --- |
| A known-format token in a new or changed file | Every file to be added or changed is scanned before anything is copied; one finding blocks the run ([`scanPlan`](../src/archive/sync.ts#L302), [`scanText`](../src/archive/secrets.ts#L273), called from [`runArchive`](../src/archive/run.ts#L323)). The same check runs on the bytes git staged ([`run.ts#L368`](../src/archive/run.ts#L368)), so a file that changed after the first scan is still caught. | ["allowSecrets archives a matching file…"](../test/archive.test.ts#L329) (a token in `deploy.md` blocks the run); ["a source file changed after the scan"](../test/archive.test.ts#L422); ["a sample from every rule is found"](../test/scanner-properties.test.ts#L262) |
| A secret in a leftover staged or hand-placed file in a target folder | `git add` of the target folders picks it up, and the staged bytes are scanned; on a finding the targets are unstaged ([`run.ts#L368-L384`](../src/archive/run.ts#L368)). Other paths in the repo are never staged or committed. | ["a secret that reached a target folder by hand"](../test/archive.test.ts#L412); ["only the configured targets are committed"](../test/archive.test.ts#L444) |
| A secret in a file or folder name | A name is committed too, so [`scanNames`](../src/archive/sync.ts#L425) runs the same rules on it before the plan is printed. The name is shown masked. | ["a secret in a file or folder name blocks the run"](../test/archive.test.ts#L390) |
| Credential files by name (`.env`, `*.pem`, `*.key`, `id_rsa*`, `.npmrc`, `.netrc`, `.ssh`, `.git`, `.credentials.json`, `.codex/auth.json`) | [`HARD_EXCLUDES`](../src/archive/exclude.ts#L103) are never copied, and a `!` pattern in the config cannot bring them back ([`findProtectedReinclude`](../src/archive/exclude.ts#L320)). `.env.example` is the one exception. | [`exclude.test.ts`](../test/exclude.test.ts#L85) ("hard excludes win over user re-include patterns"); ["archive never plans a protected file"](../test/archive.test.ts#L134); ["walkSource protects files by default"](../test/archive.test.ts#L215) |
| Symlinks in a source | A symlink is skipped, never followed, so a link to a file or folder outside the source copies nothing ([`walkSource`](../src/archive/sync.ts#L116)). | ["a symlink to a file outside the source is skipped"](../test/archive.test.ts#L527); ["a symlink to a folder holding secrets is never walked"](../test/archive.test.ts#L551) |
| A symlink inside the archive repo | The run stops before writing or deleting through one ([`assertNoDestSymlinks`](../src/archive/sync.ts#L364)), so a mirror deletion cannot reach outside the repo. | ["an archive target that is a symlink stops the run"](../test/archive.test.ts#L627) |
| Oversized files | A file over `archive.maxFileSize` is left out of the archive and listed as skipped ([`walkSource`](../src/archive/sync.ts#L144)). Gzip and ZIP output is capped at the same size when scanned, counted while inflating ([`scanFile`](../src/archive/secrets.ts#L355)). | ["copies, respects excludes…"](../test/archive.test.ts#L92) (`big.bin` is not copied); ["a gzip file too large once unpacked"](../test/archive.test.ts#L357) |
| Binary files | A binary file is archived, and its readable bytes are still scanned; the run lists it as "archived without a full secret scan" ([`scanFile`](../src/archive/secrets.ts#L355)). Compressed or encoded content is not opened, except gzip, tar and ZIP. | ["binary files are archived with a notice"](../test/archive.test.ts#L366); ["a NUL byte in a note does not switch the scan off"](../test/archive.test.ts#L382) |
| A token in a `.tar` or `.tar.gz` | Each file is scanned on its own ([`readTar`](../src/archive/tar.ts)), and every byte that belongs to no file is scanned too. An entry name is only printed, never used as a path. A damaged or cut-off archive, a sparse file and an archive inside the archive are listed as not fully checked. | [`tar.test.ts`](../test/tar.test.ts) |
| A token in a `.docx`, `.xlsx` or `.zip` | The entries are inflated in memory and scanned ([`readZip`](../src/archive/zip.ts)). An entry name is only printed, never used as a path. Encrypted, corrupt, overlapping or unlisted entries, ZIP64 and an archive inside the archive are listed as not fully checked. | [`zip.test.ts`](../test/zip.test.ts) |

## Threats it does not handle

Each item says what to do about it.

- **A secret with no recognisable format**, such as a password in a sentence.
  The scan matches token formats and `key = "value"` assignments, nothing else
  ([`SECRET_RULES`](../src/archive/secrets.ts#L42)). Keep such text out of the
  folders you archive, or add a [custom rule](../README.md#custom-rules-and-disabled-rules).
  Evasion cases are tracked in [#185](https://github.com/VefkHQ/vefkit/issues/185).
- **A secret that is already in the archive's history.** vefkit scans what it
  copies now, not old commits. Scan old commits with a history scanner such as
  gitleaks ([comparison](comparison.md)).
- **Commits you made yourself.** `--push` runs a plain `git push`
  ([`git.push`](../src/archive/git.ts#L210)), which sends every unpushed commit
  on the branch, not only vefkit's. Keep the archive repo for vefkit commits, or
  turn on your host's push protection.
- **Files listed in `allowSecrets`, and lines marked `vefkit-allow`.** Listed
  files are copied without a scan on purpose ([`createAllowMatcher`](../src/archive/sync.ts#L292)),
  and each run lists them; a marked line is skipped by the scan
  ([`scanText`](../src/archive/secrets.ts#L273)). Keep both rare. Tests:
  ["allowSecrets archives a matching file without scanning it"](../test/archive.test.ts#L329),
  ["vefkit-allow on the line accepts a false positive"](../test/secrets.test.ts#L116).
- **Credential files whose name is not on the list.** Protection by name covers
  the names under `HARD_EXCLUDES`; other files are only scanned for known token
  formats. Login files of coding agents are the known gap, see
  [#182](https://github.com/VefkHQ/vefkit/issues/182). Add such files to
  `archive.exclude`.
- **A public remote.** vefkit does not check that the remote is private. Create
  it private and check its visibility before the first `--push` ([Keep your
  archive private](../README.md#keep-your-archive-private)).
- **Personal data that is not a credential**: prompts, client names, file
  paths, other people's emails. The scan does not look for them.
- **A malicious config.** `vefkit.config.mjs` and `.js` run code when loaded.
  vefkit never loads one it only found in a folder; you must pass `--config`
  ([`findConfigFile`](../src/config.ts#L398)). Test: ["a JavaScript config that
  was only discovered is never run"](../test/config.test.ts#L200). Read a config
  from someone else before you pass it.
- **A compromised dependency of your own tooling.** vefkit has no runtime
  dependencies ([`package.json`](../package.json)), but git, Node and your
  agent's tools are outside its control. A CI guard for the promise is
  tracked in [#89](https://github.com/VefkHQ/vefkit/issues/89).

## Open hardening work

Open issues labelled [`security`](https://github.com/VefkHQ/vefkit/issues?q=is%3Aissue+is%3Aopen+label%3Asecurity),
as of 2026-12-22. This table can lag behind the issue tracker; the tracker is
the source of truth.

| Issue | What |
| --- | --- |
| [#79](https://github.com/VefkHQ/vefkit/issues/79) | Prove that no output ever prints a secret, and show less of it |
| [#86](https://github.com/VefkHQ/vefkit/issues/86) | OpenSSF Scorecard workflow |
| [#89](https://github.com/VefkHQ/vefkit/issues/89) | CI guard for the zero-runtime-dependency promise |
| [#108](https://github.com/VefkHQ/vefkit/issues/108) | This page |
| [#171](https://github.com/VefkHQ/vefkit/issues/171) | Scan permission allow entries in `.claude/settings.local.json` |
| [#182](https://github.com/VefkHQ/vefkit/issues/182) | Protect agent login files (`.credentials.json`, `.codex/auth.json`) |
| [#185](https://github.com/VefkHQ/vefkit/issues/185) | Evasion test table for the secret scan, with known limits listed |
| [#186](https://github.com/VefkHQ/vefkit/issues/186) | Property and fuzz tests for the four session readers |

## When a secret gets through

1. **Rotate it first.** Treat it as public the moment it left your machine. The
   scan prints a rotate link for many token types.
2. **Then clean the history.** Deleting the file in a new commit is not enough;
   follow your host's guide, for example GitHub's [removing sensitive data from
   a repository](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository).
3. If vefkit should have caught it, open an issue without the value, or report
   it privately as described in [SECURITY.md](../SECURITY.md).
