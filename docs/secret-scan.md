# The secret scan

How `vefkit archive` and `vefkit scan` look for secrets, what each rule reads
and leaves out, and how to adjust them. The list of detected formats is in the
[README](../README.md#the-secret-scan).

## What a finding shows

A finding shows the file and line (or `name:` for a secret in a file or folder
name), the rule and its description, the rotation link when one is known, and a
redacted preview: **at most the rule's fixed public prefix** (such as `ghp_`,
`AKIA`, `sk-ant-`, `sk-or-v1-`, `r8_`, `SG.` or
`https://hooks.slack.com/`), followed by `******** (N chars)`. Generic
rules — private key blocks, AWS secret access keys, Discord webhook tokens,
Telegram bot tokens, passwords in `curl` commands, `Authorization: Bearer`
headers, passwords inside URLs, hard-coded secret assignments (quoted or as `KEY=value`)
and custom rules — have no public prefix, so their preview is only `******** (N chars)`.

A finding never shows any other part of a secret: no head, tail or middle of
the value; no unmasked secret in a file or folder name (including finding paths
and mirror-removal lines); and no secret echoed by a config, git or CLI error,
including `git push` output (those messages are masked before they are printed
with built-in and configured custom rules). This applies to text, JSON and SARIF
output, in normal, `--verbose` and `--dry-run` runs alike.

## What the rules leave out

Obvious placeholders (`your_api_key`,
`<token>`, `xxxx…`) and closed private key blocks without a key in them are ignored, and so are vendor sample keys such as
`AKIAIOSFODNN7EXAMPLE` (see [Allow patterns](#allow-patterns-and-the-sample-filter)). So are values of such assignments that point
at a secret instead of being one: a file path, a URL without credentials, a
`${VAR}` reference or an upper-case variable name such as `ANTHROPIC_API_KEY`.
The assignment rule reads at most 64 characters of a key name on each side of
the keyword (`api_key`, `secret`, `token`, `password`, `private_key`), which
keeps it fast on very long lines: a single unbroken name with more than that
around the keyword is not matched. A `.` or `-` in the name starts the count again.

## What each rule reads

Two rules read what is typed into a shell, which is where a session transcript
keeps most of its secrets: `command-password` finds a password given as an
argument to `sshpass -p`, `docker login -p`/`--password`, `redis-cli -a`,
`--password` of `mysql`, `mysqldump`, `mariadb` and `wget`, `-pPASSWORD` of
the three MySQL clients, `kubectl --from-literal` for a name that contains
`password`, `secret`, `token` or `api_key`, and `aws configure set
aws_secret_access_key`. It also finds one that is piped in:
`echo '…' | sudo -S`, or into a command with `--password-stdin` or
`--with-token`. `gh secret set NAME --body …` and a `.netrc` line in a script
(`machine … login … password …`) count as well, and so do `WITH PASSWORD '…'` and
`IDENTIFIED BY '…'` in SQL. `api-key-header`
finds the value of an `X-API-Key` header. A shell variable (`-p "$PASSWORD"`)
and `--password-stdin` by itself are not findings. For the short flags (`-p` of the MySQL
clients, `-a` of `redis-cli`) the name has to be the command itself: at the
start of a line, after `;`, `|`, `&`, a quote, `run:` or `RUN`, with `sudo`,
`env`, a path or `docker exec` in front. A container called `mysql` in
`docker run --name mysql -p3306:3306` or a file called `mysql.c` is not one.

`generic-secret` leaves out a value that only points at a secret: under a name
that ends in `name`, `header`, `label`, `field`, `param`, `path`, `file`, `env`,
`var`, `ref`, `type`, `prefix`, `attr`, `policy`, `audience`, `action`, `button` or `tag`, a value made of
plain words joined by `-`, `_`, `/`, `.` or `:`, or written as one (`MasterPasswordField`)
(`SECRET_KEY_HEADER = "x-secret-key-name"`, `secret_name = "prod/db/primary"`). The
same holds for the `existingSecret` of a Helm chart.
A value with a digit, or the same value under another name, is still reported.
It also leaves out a value without digits that repeats its name
(`changePassword: "label.change-password"`, `refresh_token: "test-refresh-token"`),
a sentence in a script written without spaces (a Japanese or Thai translation of
"wrong password"), and the name of a resource or a digest (`arn:…`, `urn:…`,
`op://…`, `sha256:…`, `example.com/rac/ssh-token`), a template with named
fields (`session:{user_id}:token`), a list of names in capitals
(`DB_PASSWORD,API_TOKEN`) and what a command prints (`$(</run/secrets/db)`).
A value that a tool encrypted so that it can be committed is not a finding for these
rules either: SOPS and hiera-eyaml (`ENC[…]`), Jasypt (`ENC(…)`), Spring Cloud Config
(`{cipher}…`), dotenvx (`encrypted:…`) and Sealed Secrets.
`aws-access-key` leaves out the key ID in a presigned S3 link
(`X-Amz-Credential=…`): every such link carries it, and the ID alone gives no
access. The link itself works until it expires.
`url-credentials` leaves out the bare word `password` (`user:password@host`), a
variable of the code around it (`{user}:{config.password}@`) and a user name that
is its own password on this computer (`postgres:postgres@localhost`).

`config-secret` finds a value without quotes in YAML, INI or a properties file
(`password: …`, `client_secret = …`). The value needs 16 characters, a letter and a
digit, and words with a number are not one. Under a name that ends in `password`,
`passwd` or `passphrase` 12 characters are enough, with quotes or without.

`named-secret` finds a value that stands apart from its name: `name: DB_PASSWORD`
with `value: …` next to it or on the line below (a Kubernetes manifest, the
environment of a container), `<add key="ApiKey" value="…"/>`, `<password>…</password>`,
`<string name="api_key">…</string>` and the default in `${DB_PASSWORD:-…}`. The value
needs 12 characters, with a letter and a digit. The hidden fields of a web form (`authenticity_token`) are not findings.

`connection-password` finds `Password=…`, `Pwd=…` and `SharedAccessKey=…` in a
connection string (`Server=…;User Id=sa;Password=…;`), 8 characters or more, with a
letter and a digit.

`env-secret` finds a value without quotes, as in a `.env` file, an `export`,
`setenv DB_PASSWORD …`, `set -gx DB_PASSWORD …`, `ENV DB_PASSWORD …` or
`docker run -e DB_PASSWORD=…`. The name is in capitals and ends in `_KEY`,
`APIKEY`, `SECRET`, `TOKEN`, `PASSWORD`, `PASSWD`, `PASSPHRASE` or `_PWD`, where
an ending such as `_PROD`, `_OLD`, `_BASE` or `_2` may follow. The value has 12
characters or more, with a letter and a digit. Not findings: `$OTHER_VAR`, a
path, a URL, a function call, an example (`abc123…`, `whsec_…` cut short with
`...`), words joined with a number (`node-modules-v2`), and names that say the
value is public or only an identifier (`VAPID_PUBLIC_KEY`, `CACHE_KEY`). A
password made only of letters, or of words and a number, is therefore missed.

`url-query-secret` finds a credential in the query string of an `http(s)` or JDBC URL
(`?api_key=…`, `access_token`, `auth_token`, `client_secret`, `token`,
`secret`, `password`), 16 characters or more. The download link that Firebase makes
for a file (`?alt=media&token=…`) is not one. Other parameter names
(`page_token`, `code_challenge`, `state`) are not read. `bearer-token` also
reads the `Token` scheme (`Authorization: Token …`).

`basic-auth-header` finds an `Authorization: Basic` value, but only when it is
valid base64 that decodes to printable `user:password` text with a password of
four characters or more. The decoded text is never printed. The pairs that
documentation uses (`user:password`, `username:password` and the `Aladdin`
example of RFC 7617) and placeholder passwords are not findings.

## Escaped and encoded text

Text inside a JSON string is read without its escapes as well, at any depth:
`\"password\": \"…\"` in a transcript line or on a page made from a session is the
same finding as `"password": "…"`, and `\n` counts as a line break. The finding
is on the line of the file.

Base64 is looked into too, because a secret pasted as `echo … | base64` or a
Kubernetes `Secret` does not show its plain text. A run of 24 or more base64
characters (standard or URL-safe alphabet, with or without `=` padding) is
decoded, and the decoded text is scanned with the same rules. The finding stays
on the line of the original value, and its description ends with
`(inside base64)`. `archive.decodeDepth` sets how many levels are opened: `1` by
default (one value decoded once), up to `3` for base64 inside base64, `0` to
switch it off. Not decoded: the payload of a `data:image/…`, `data:audio/…` or
`data:video/…` URL (a screenshot is a file, not text), and any value that does
not decode to UTF-8 text without control characters (an image, a hash, an
archive). Base64 that `base64` wrapped over several lines (full lines of 76
or 64 characters and a shorter last one, also with CRLF) is joined before
decoding, so a token that crosses a line break is found; the finding is
reported on the first line of the block. The built-in sample filter and
`allowPatterns` apply to decoded text as well. One file may produce at most
8 MiB of decoded bytes over all its values and levels; the rest of the file is
scanned as plain text only, and the file is listed as not fully checked (`scan`
and `archive` never print "clean" for it). Size counts even when the value
turns out to be binary, so a large blob cannot slow a run.

## Approved commands in Claude Code settings

Claude Code saves "Don't ask again" approvals as command strings in
`.claude/settings.local.json` and `.claude/settings.json`. `vefkit archive`
checks each `permissions.allow` entry on its own: a command that embeds a
credential is reported by its key path (for example `permissions.allow[0]`),
with the credential redacted. The approved command is never printed and the
settings files are only read, never rewritten. Only settings files the plan
would copy are checked (an `archive.exclude` rule keeps them out), a value
already reported by another rule is not reported twice, and the check honours
`secrets.disabledRules` (`"claude-permission-allow"`) and
`secrets.allowPatterns`.

## Files to archive without a scan

When you cannot edit the file (generated exports, vendor docs full of example
tokens), list it in `archive.allowSecrets`, with the same pattern syntax as
`exclude`, relative to the source folder:

```json
{ "archive": { "allowSecrets": ["vendor-docs/**", "fixtures/fake-keys.md"] } }
```

Matching files are copied **without being scanned**, so keep the list narrow.
Every run prints which files skipped the scan.

## Compressed files and containers

Gzip files (`.gz`), and zstd files (`.zst`) with Node 22.15 or later, are unpacked
in memory and scanned like text. The unpacked
output is capped at `archive.maxFileSize` (10 MB by default), which is also the
limit against gzip bombs. Only one level is unpacked: a gzip inside a gzip is
treated as a binary file. Of a gzip file that is corrupt or larger than the cap,
the part that could be unpacked is scanned. Such a file, and any binary file, is
still archived, but the run lists it as archived without a full secret scan. In a
binary file only the readable bytes are checked: a token stored as plain text in
it still blocks the run, but compressed or encoded content is not opened. If such
a file may contain credentials, add it to `archive.exclude`.

A tar archive, as it is (`.tar`) or in a gzip (`.tar.gz`, `.tgz`), is read file by
file, and a finding names the file inside: `in/notes.md line 3`. It is recognised
by its content, not by its name. File names, records and anything that is not
part of a file are checked too. An archive that is cut off or damaged, holds a
sparse file, more than 50,000 entries or another archive is listed as not fully checked.

ZIP containers are opened in memory the same way: `.docx`, `.xlsx`, `.pptx`,
`.odt`, `.epub` and plain `.zip` (`*.zip` is excluded by default, so it is
scanned only when you name it or re-include it). A finding names the file
inside, for example `word/document.xml line 2`. The size cap is for all of its
entries together, and at most 10,000 entries are read. A container that is encrypted, corrupt,
over a limit, in ZIP64 format or packed with another method than Deflate, and
one with another archive inside, is listed as not fully checked. In Word,
PowerPoint and Excel files the text of each paragraph or cell is put together
first, so a token with half of it in bold is found too.

## Text encodings and broken lines

Text is read as UTF-8, with or without a BOM, or as UTF-16 when the file starts
with a BOM. `\r\n`, `\n` and a lone `\r` give the same findings and line
numbers. A file in another encoding (Latin-1, for example) is listed with the
reason `not text`: its readable bytes are still checked, but it does not count
as scanned. Paths in every report use `/`, on Windows too.

Each line is also checked with invisible characters removed and with JSON, URL,
HTML and e-mail (`=3D`) escapes decoded once, so a token in a JSON string or a
link is still found. The codes for terminal colors are removed too. A token that a terminal or an editor broke over up to four lines is put
together again and reported on its first line; this covers formats with a fixed
prefix, not passwords or `api_key = "…"` assignments.

## Speed and limits

10,000 notes of about 4 KB are scanned in about 2 seconds on an Apple M4 Pro. The full
table, and how to measure it on your machine, is in [performance.md](performance.md).

This is a safety net, not a guarantee. It catches known token formats; it cannot
know that a random-looking string in prose is your password. For repos that
matter, also turn on your git host's push protection
(see [Keep your archive private](../README.md#keep-your-archive-private)).
[threat-model.md](threat-model.md) lists what the scan handles, with
the code and test for each, and what it does not.

## Custom rules and disabled rules

Teams have their own token formats, and sometimes one built-in rule is too
noisy for a set of files. A top-level `secrets` section in `vefkit.config.json`
covers both:

```json
{
  "secrets": {
    "disabledRules": ["jwt"],
    "allowPatterns": ["^SEALED\\["],
    "rules": [
      { "id": "acme-key", "description": "ACME internal key", "pattern": "\\bacme_[a-z0-9]{32}\\b" }
    ]
  }
}
```

- `disabledRules` lists built-in rule ids to switch off (`vefkit rules` prints
  them). An unknown id is a config error.
- `rules` adds your own. `id` is kebab-case and must not be the id of a
  built-in rule. `pattern` is a JavaScript regular expression source; in JSON
  every backslash is written twice. `flags` is optional and can only be `"i"`.
- A pattern that does not compile, or that matches the empty string, is a
  config error (exit code `2`) that names the rule.
- Custom findings print like built-in ones, with a redacted preview, and block
  the commit the same way.
- When rules are disabled, every run prints one line, for example
  `! secret rules disabled: jwt`, so a weakened scan stays visible. In
  `--format json` output the same ids are in `disabledRules`.

`vefkit archive` and `vefkit index` read the section from their config.
`vefkit scan` reads no config by default; pass `--config <path>` to scan with
the same rules. Patterns run on every line of every scanned file: keep them
anchored and simple, because a slow expression slows the whole run.

## Allow patterns and the sample filter

Two things drop a finding by its value, and both are counted:

- `allowPatterns` is a list of regular expressions (JavaScript source, no
  flags, at most 200 characters each). A finding whose value matches one is
  dropped. The value is the secret itself: the whole token for a token format,
  the quoted value for `api_key = "…"` style rules, and it is cut to its first
  512 characters before the match. In the example above, `^SEALED\[` lets
  the `SEALED[…]` values of a team's own encryption tool through; the formats of
  SOPS and similar tools are known already. A pattern that does not
  compile, that is too long or that matches the empty string is a config error
  (exit code `2`) that names the entry. Keep patterns anchored and simple: a wide
  one such as `.` hides every secret in the run, and the length limits bound
  the work but do not make a nested quantifier such as `(a+)+$` safe.
- The built-in sample filter drops a token that is clearly a documentation
  sample: a value of a token format that contains `EXAMPLE`, `PLACEHOLDER`,
  `YOUR_` or `YOUR-` in upper case (`AKIAIOSFODNN7EXAMPLE`), or eight `x`
  or `X` in a row. It is on for every run, is not configurable and also applies to your
  own `secrets.rules`, so keep those narrow. Values of
  `api_key = "…"` style rules already skipped the usual placeholders
  (`your_api_key`, `<token>`, `${VAR}`, `changeme`); that did not change.
  A key that only looks like a sample, such as one with its last character
  changed, is still a finding.

`vefkit scan` and `vefkit archive` print how many findings were let through,
for example `2 findings let through by the built-in sample filter or
secrets.allowPatterns`, and the JSON documents carry the count as `suppressed`.
The line is printed every run when `allowPatterns` is set.

## Scan any folder

The same rules run on their own, with no config file and no git repo:

```bash
npx @vefkhq/vefkit scan .    # the current folder, without installing
vefkit scan notes/ deploy.md       # folders and single files
vefkit scan . --exclude "vendor/"  # can be repeated
vefkit scan . --gitignore          # also skip what .gitignore ignores
pbpaste | vefkit scan -            # standard input, reported as (stdin)
vefkit scan --staged               # what git commit is about to record
```

```text
✗ Secret scan: 1 finding in 1 file. 2 files scanned, 1 skipped.
  notes/deploy.md
    line 2: GitHub token [github-token]  ghp_******** (40 chars)
    excluded: 1 by .env
```

Nothing is written. Folders are walked with the noise excludes (`.git/`,
`node_modules/`, build output, media, archives), so `.env` files, key files and
raw `.jsonl` transcripts are scanned too. Add `--as-archive` to skip them the way
`archive` does, for a preview of what archive would block. The summary says how
many files were skipped and why. Symlinks are never followed. Binary files and files that
cannot be read are counted as skipped, not as scanned; a token stored as plain
text in a binary file is still reported. A file that is not valid UTF-8 is
counted the same way, with the reason `not text`. Gzip, zstd (with Node 22.15 or
later) and ZIP files (`.docx`, `.xlsx`) are unpacked once and scanned like text. A file over 10 MB, a file or
folder that cannot be read, and a gzip or ZIP that cannot be read in full are
not checked, or only in part, and `scan` lists them by name under "Not checked
for secrets". A run that did not check some file never prints "clean".
`--max-size 2GB` raises the limit, for long transcripts and logs: plain text over
10 MB is read a piece at a time, so it does not fill the memory. The exit code is `1` when
something is found, so it works in scripts.

`vefkit scan` checks `permissions.allow` in the same two Claude settings files
as its own set of scan units. A finding names the entry key path
(`permissions.allow[0]`) instead of printing the approved command or its
credential, and the files are never rewritten. Each finding carries a digest
of the matched value, so `scan --write-baseline` hides only that credential;
`--config` applies `secrets.disabledRules` (`"claude-permission-allow"`) and
`secrets.allowPatterns` to this check too. An explicit `-e .claude/` opts out;
`--as-archive` and `--gitignore` do not hide the check.

`--gitignore` is off by default: a file git would ignore can still hold a live
secret, so the default looks at it. With the flag, each scanned folder's root
`.gitignore` adds its patterns to that folder's excludes and those files are
counted as `ignored by .gitignore` in the skipped summary. Only the root file
is read (not nested or global ignore files), no git command runs and no git
repo is needed. A file passed directly as a path is always scanned even if a
pattern matches it, and an explicit `-e` still wins over a `.gitignore` line.
The patterns use the same matcher as `exclude`: `*`, `**`, `?`, a trailing `/`,
a leading `/` and a leading `!` with last match winning. Character classes and
backslash escapes are not supported: those lines are ignored and listed with
`--verbose`. Protected credential files (`.env`, keys, ...) are always scanned
with the flag too — whether a `.gitignore` line names them directly or ignores
the folder holding them — though git metadata (`.git/`) is never walked and an
explicit `-e` still wins. Only the first 1 MB of `.gitignore` is read; a larger
or unreadable one is not applied and is reported in the output.

## Adopt it in a repo that already has findings

A team that turns `vefkit scan` on in an old repo gets every old finding on day
one. A baseline records them, so only new ones fail from then on:

```bash
vefkit scan . --write-baseline   # writes .vefkit-baseline.json, exits 0
vefkit scan .                    # reads it: only findings not in it, exits 1 if any
```

```text
✓ Secret scan: clean. 42 files scanned, 3 skipped.
  2 findings suppressed by baseline .vefkit-baseline.json.
  Resolved, no longer found (1):
    notes/old.md  [github-token]
  Run vefkit scan --write-baseline to rewrite the baseline without them.
```

The file lists, sorted, a fingerprint, the rule id and the path of each finding.
The fingerprint is a SHA-256 of rule id, path and the matched text, so a finding
that moves to another line stays suppressed and a changed secret is new. No
secret value, preview or line number is stored, and writing the baseline twice
gives the same bytes. Commit it. `scan` reads `.vefkit-baseline.json` in the
folder it runs from when it exists. From a subfolder, name the one further up:
`vefkit scan --baseline ../.vefkit-baseline.json`. `--baseline <path>` reads another file (and
fails if it is missing or not a baseline) and `--no-baseline` ignores it.
`--write-baseline` writes every current finding. Entries for files that run did
not check (outside the paths given, excluded, skipped) are kept, so a partial
run never drops them. Rewriting a baseline lists every finding it did not have
before, so nothing new is accepted unseen. A finding stays suppressed when its
file is renamed, or when an update of vefkit gives it a more exact rule; a second
copy of the secret in another file is new. After an update a
few old findings can still come back, when a rule now reads more of the value:
look at them, then rewrite the baseline. The same secret repeated in one file is one entry. Entries
for files that were not checked are never listed as resolved. With `--format json` the document
gains `"baseline": { "file", "suppressed", "resolved", "moved" }`: `resolved` is a
list of `{ "rule", "file" }`, `moved` of `{ "rule", "file", "from" }`.

**A baseline hides real secrets.** Everything in it is still in the repository
until someone rotates it. Treat the baseline as a to-do list, not as approval,
and rotate the credentials it lists. A short or guessable secret can be
confirmed by someone who already knows the rule and the path, so keep the file
as private as the repository.
