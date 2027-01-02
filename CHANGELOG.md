# Changelog

All notable changes to vefkit are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

An entry that came from a pull request ends with `By @user in #PR.`, so the
release notes can credit its author.

## [Unreleased]

### Added

- `vefkit lint`: new rule `memory/agents-too-large` (warning) reports an
  `AGENTS.md` that exceeds Codex's default `project_doc_max_bytes` limit of
  32 KiB. By @AboRady5 in #278.
- New lint rule `settings/invalid-json`: a `.claude/settings.json` with a comment
  or a trailing comma is skipped by Claude Code, with its `deny` rules and hooks.
  `vefkit lint` reported such a file as clean.
- `vefkit lint` reads `hooks/hooks.json` of a Claude Code plugin: unknown events
  and hook types, a missing `"hooks"` wrapper, a matcher that is ignored, and a
  script below `${CLAUDE_PLUGIN_ROOT}` that does not exist.
- New lint rule `settings/schema`: a field of the wrong type, such as
  `"deny": "Read(.env)"` instead of a list, after which Claude Code may not load
  the file.
- `vefkit archive`: `"sessionFormat": "gemini"` turns Gemini CLI sessions
  (`~/.gemini/tmp`) into Markdown pages with the prompts and replies. Rewound
  messages are left out, and a conversation shortened with `/compress` stays
  complete (closes #219). `{ "preset": "gemini", "to": "gemini" }` and
  `vefkit init --preset gemini` find the folder, and `GEMINI_CLI_HOME` is
  honoured.
- Secret scan: the text inside ZIP containers (`.docx`, `.xlsx`, `.pptx`,
  `.epub`, `.zip`) is checked by `scan` and `archive`, one level deep. A finding
  names the file inside (`word/document.xml line 2`; `member` in JSON). A
  container that is encrypted, corrupt or over the size limit is listed as not
  fully checked (closes #217).
- `vefkit lint`: `agent/frontmatter` warns about a misspelled tool in `tools` or
  `disallowedTools` (`Wrte`), a misspelled model, and a value of `memory`, `effort`,
  `isolation` or `color` that Claude Code does not document.
- `vefkit lint` checks Cursor's `.cursor/mcp.json` with the `mcp/` rules that hold
  there: broken JSON, wrong fields, hard-coded credentials, packages without a
  version, plain `http://` servers, a home folder given to a filesystem server.
- `archive` reads the sessions Codex has compressed (`.jsonl.zst`), with Node 22.15
  or later. Until now such a session was left out, and with `"mirror": true` its
  page was removed once Codex had replaced the `.jsonl` file. A compressed session
  that cannot be read keeps the page it has.
- Zstandard files are unpacked and checked for secrets like gzip files, with the
  same version of Node.
- `vefkit scan --max-size 2GB` also checks text files over 10 MB, a piece at a
  time. Long agent transcripts are often larger than that and were only listed as
  not checked.
- `"onSecret": "redact"` on a session source archives its pages with every found
  value replaced by `[REDACTED:<rule>]` instead of blocking the run. The default
  stays `"block"`, and ordinary files always block. Pages archived with a value
  earlier are masked on the next run, and the run says that Git history keeps them.
- Claude Code pages and the index of a project show the title of the session, the one
  you gave it or the one Claude Code made. The index listed first prompts only, which
  look alike when sessions start from the same text.
- Claude Code and Codex pages say `[Image]` where you attached an image. The image itself
  stays out; until now a prompt with nothing but an image left no trace, only its reply.
- The root `INDEX.md` lists a session page by its title or first prompt, and the index
  of a project with the name of its folder. All of them had the same name before.
- New guide: [get a deleted file or an older version back](docs/guides/get-a-file-back.md)
  from the archive.
- A run blocked by findings in session pages ends with the `archive.exclude` lines
  that leave those sessions out, ready to paste.
- Secret scan: `grafana-token` also finds Grafana Cloud access policy tokens (`glc_`).
- Secret scan: `gitlab-token` finds every token prefix GitLab documents (deploy,
  runner, job, trigger, feed, agent and more), `slack-token` app-level and rotating
  tokens, `slack-webhook` the addresses that start a workflow, `cloudflare-token`
  the Origin CA key. New rule `webhook-secret` for `whsec_` signing secrets.
- Secret scan: `command-password` also finds a password that is piped into a
  command: `echo '…' | sudo -S`, `echo … | docker login --password-stdin` and
  `echo … | gh auth login --with-token`.
- Secret scan: new rule `config-secret` finds a secret without quotes in YAML, INI and
  properties files, such as `password: …`, `client_secret = …` or the `_authToken=…`
  of an `.npmrc`. Turn it off with `"disabledRules": ["config-secret"]`.
- Secret scan: new rule `named-secret` finds a value that stands apart from its name:
  `name: DB_PASSWORD` with `value: …` beside it or on the next line, as in a Kubernetes
  manifest, `<add key="ApiKey" value="…"/>`, `<password>…</password>` and
  `<string name="api_key">…</string>`.
- Secret scan: new rule `connection-password` finds the password in a connection string
  (`Server=…;User Id=sa;Password=…;`), also `Pwd=…` and the `SharedAccessKey=…` of Azure.
- Secret scan: finds the value that code uses when a variable is not set
  (`process.env.JWT_SECRET || "…"`, `os.getenv("JWT_SECRET", "…")`, `${JWT_SECRET:-…}`), a
  value set by index (`config['db_password'] = '…'`) and the `Authorization` header in a
  HAR file or a call (`setHeader("Authorization", "Bearer …")`).
- Secret scan: a password of 12 to 15 characters is found in a config line or in quotes
  (`password: …`, `DB_PASSWORD="…"`), no longer only in `DB_PASSWORD=…`.
- Secret scan: a value that SOPS, hiera-eyaml, Jasypt, Spring Cloud Config, dotenvx or
  Sealed Secrets encrypted to be committed is no longer a finding.
- Secret scan: fewer false alarms in NixOS, Grafana, Jenkins and OAuth settings
  (`$__file{…}`, `#jwtsecret#`, `passwordVariable: '…'`, `client_secret_basic`), for
  the `publicKeyToken` of a .NET assembly and for the key of a stored setting.
- Secret scan: a private key block in documentation that is closed and has no key in it
  (`...` between the two markers) is no longer a finding, nor is the ARN of a secret in
  AWS Secrets Manager. A block without its end is still one.
- Secret scan: `env-secret` also reads `setenv X …`, `set -gx X …` and `ENV X …`,
  `command-password` reads `gh secret set X --body …`, `machine … login … password …` and
  `CREATE USER … WITH PASSWORD '…'` or `IDENTIFIED BY '…'` in SQL,
  and `url-query-secret` the address of a JDBC database.
- Secret scan: new rule `env-secret` finds a secret without quotes, such as
  `DB_PASSWORD=…` or `export API_KEY=…` in a note, a session or a `.env` file
  (closes #9). It follows the idea of #67 by @mydd7.
- Secret scan: text inside a JSON string is also read without its escapes, so
  `\"password\": \"…\"` in a session transcript is found (closes #133). First
  written for `.json` and `.jsonl` in #160 by @AmmarJamil23; it now covers every file.
- Secret scan: a finding in a `.tar` or `.tar.gz` names the file inside and its
  line there (`in/notes.md line 3`; `member` in JSON), and a clean archive counts
  as scanned. Before, the line was counted over the whole archive (closes #304).
- Secret scan: a token that Word, PowerPoint or Excel splits over several text
  runs, for example because half of it is bold, is found (closes #291).
- Secret scan: of a gzip file, or a file in a ZIP container, that is corrupt or
  over the size limit once unpacked, the first part is checked. It is still
  listed as not fully checked (closes #292).
- `vefkit lint`: new rule `settings/broad-permission` (warning) reports an
  `allow` entry in a project's `.claude/settings.json` that covers every shell
  command, or credential folders such as `~/.ssh`. `settings/ignored-permission`
  now also reports `allow`, `ask` and `deny` entries without effect, for example
  `Write(secrets/**)` in `deny`, which blocks nothing (closes #247).
- `vefkit lint` checks `GEMINI.md` and GitHub Copilot's instruction files
  (`.github/copilot-instructions.md`, `.github/instructions/**/*.instructions.md`)
  for hidden characters and comments, download-and-run commands, credentials and
  missing npm scripts, and `GEMINI.md` also for imports of missing files
  (closes #220).
- `vefkit doctor` notes when the folders that hold Claude Code or Codex
  sessions can be read by the group or by other users of the machine, and
  prints the `chmod` command that closes them. It reads mode bits only, changes
  nothing, keeps exit code 0 and is skipped on Windows.
- `vefkit lint`: new rule `agent/frontmatter` (error) reports a subagent file in
  `.claude/agents/` that Claude Code skips or reads differently than written: a
  missing `name` or `description`, a wrong `tools` value, an unknown
  `permissionMode`, or a misspelled field (closes #221). By @mehmetalikaner in #277.
- `vefkit lint`: `mcp/unpinned-package` also checks servers started with
  `pnpm dlx`, `yarn dlx`, `bun x`, `uv tool run` or `pipx run` (closes #274).
  By @Kartikey22196 in #283.
- A recipe for a daily `vefkit archive` with Windows Task Scheduler
  (`schtasks /create`) in `docs/recipes.md`, with the commands to see the last
  result, run it once and delete it. By @mahabub407 in #282.
- A guide to keeping Codex sessions as Markdown in a private git repo
  (`docs/guides/keep-codex-sessions.md`). By @daichunghy in #285.
- `vefkit lint`: new rule `mcp/broad-root` (warning) reports a filesystem MCP
  server given the home directory or disk root (including via Docker `--mount`
  or `-v`) instead of one project folder (closes #275). By @techkayacodes in #279.
- `vefkit doctor` now includes Gemini CLI (`~/.gemini/tmp`, respecting
  `GEMINI_CLI_HOME`) in the session folder permission check (closes #289). By
  @vanshoberoi-dev in #293.
- Secret scan: new rule `supabase-secret-key` detects Supabase secret keys
  (`sb_secret_` followed by 20-200 characters), ignoring publishable keys and
  snake_case names (closes #297). By @rajatkolhapure in
  #305.
- Secret scan: new rule `shopify-token` detects Shopify access tokens (`shpat_`
  and `shppa_` followed by 20-200 characters), ignoring repeated `x` examples
  and snake_case names (closes #296). By @rajatkolhapure in #306.
- Secret scan: new rule `vault-token` detects HashiCorp Vault 1.10+ tokens
  (`hvs.`, `hvb.`, and `hvr.` followed by 24-200 characters) (closes #295).
  By @rajatkolhapure in #307.
- Secret scan: new rule `tailscale-key` detects Tailscale `api`, `auth`,
  `client`, `scim`, and `webhook` keys (`tskey-<type>-<id>-<secret>`)
  (closes #294). By @rajatkolhapure in #308.
- Secret scan: new rule `notion-token` detects Notion tokens (`ntn_` followed
  by 11 digits and 35 alphanumeric characters) (closes #309). By @vanshoberoi-dev in #313.

### Changed

- A run that the secret scan blocks prints the files the way `archive.exclude` and
  `archive.allowSecrets` want them, ready to copy.
- `vefkit archive` makes the page of a session again only when the session, the
  settings or the page changed. With 680 sessions (14.5 GB) a run after one more
  session takes 1.2 s instead of 9.2 s.
- The secret scan is about a quarter faster on session transcripts: the
  slowest rules look for a cheap part of what they match before the whole pattern
  runs, and a long name is no longer decoded as base64 to the end.
- `vefkit archive` says next to each file why it could not be fully checked for
  secrets, instead of one list of all possible reasons.
- The README is shorter. The full reference is in pages under `docs/`, beginning with
  [how the secret scan works](docs/secret-scan.md).
- The Claude Code skill says what to do when vefkit is not installed or there is no
  config yet, and offers `archive.exclude` for a file that need not be archived.
- SARIF output: every rule has the help text GitHub code scanning asks for, with the page
  where you rotate the key, and secret rules are shown there with a severity and a
  precision. Files that could not be checked are listed as warnings of the run. Before,
  such a document looked the same as a clean one.
- `vefkit lint`: `skill/name-mismatch` reports a name such as `team:review` in
  the folder `review` once, with the name to write, instead of as two errors.
- A mistyped command prints the likely name and a pointer to `--help` instead of the
  whole help, and `--json` or `--sarif` prints `Did you mean "--format json"?`.
- `vefkit doctor --sessions` lists the sessions it found before the tools it did not find.
- Run in a subfolder of the archive, `vefkit archive` says where the config file is.
- `vefkit --help` ends with the first commands to run and a link to the docs.
- `vefkit init` says what to do next in order, and how to let it fill in your folder.
  An error about an empty `sources` shows an example, and an unknown rule id no longer
  prints the names of all rules.
- A mistyped option prints the message, the usage line and a pointer to `--help`.
  The whole help used to follow and push the message off the screen.
- `vefkit archive` reads sessions on up to four threads when there are 8 MB or more.
  A run over 670 Claude Code sessions (14 GB) without changes went from 29 s to 8.5 s.
- The secret scan looks for the tokens of 30 services with one search instead of one
  each: session transcripts take 40% less time, source code a quarter less. The
  findings are the same.
- The secret scan is faster. Lines that match no rule cost less, and
  `vefkit scan` checks the files on up to four threads when there are 8 MB or
  more of them: 250 MB in 50 files went from 33 to 3.3 seconds on an Apple M4
  Pro. Findings, order and exit codes are the same.
- `vefkit archive` is faster in the same way, and it no longer starts one git
  process per file for the check before the commit: a first run over 3,000 small
  files went from 28 to 2 seconds, and one over 100 MB in 20 files from 9.6 to
  3.3. The report, the commit and the exit codes are the same (closes #218).

### Fixed

- `generic-secret` also reads `token := "…"` (Go), `'password' => '…'` (PHP, Ruby),
  `token: String = "…"` (a declared type) and `define('DB_PASSWORD', '…')`. There the
  value needs two digits, because code gives many constants a name in that way.
- `vefkit archive` no longer deletes a file for good. With `"mirror": true` a file in an
  archive folder that the source does not have was deleted even when it was never
  committed, such as your own file in a folder you chose as `"to"`, or one you had just
  brought back from an old commit. It is now committed first, the run names it, and the
  next run deletes it. In JSON output `keptUncommitted` counts these files.
- `vefkit init --preset claude-code` writes `"mirror": false`. With `true`, the archive
  deleted a page as soon as Claude Code had deleted the transcript, after 30 days by
  default. In a config that has `true`, the run now says how many session pages it
  deletes for that reason and how to keep them.
- The links of the [threat model](docs/threat-model.md) go to the file that holds the
  function or test. They went to line numbers that had moved.
- `vefkit archive` also stops while a `git revert` or `git am` is in progress. Its commit
  ended the revert and left the conflict behind. A dry run now says that the real run
  would stop.
- Claude Code pages were missing what you typed while Claude was still working: Claude
  Code saves such a message in another kind of record. It now stands in its place in
  the conversation. So do messages from other sessions, in the form newer versions
  write, and messages from subagents that run in the background, shortened like a tool
  result. A page that only gains messages is not reported as changed.
- The secret scan finds a password under a name that ends in `_pass` (`ansible_ssh_pass`,
  `SMTP_PASS`, `$dbpass`), one that PHP sets (`$password = '…'`, `$config['db_password'] = '…'`),
  `**Password:** …` and `API key: …` in Markdown, and keys in quotes under names such as
  `primary_access_key`, `encryption_key` and `signingKey`. The rules for a form field in Laravel
  (`'token' => 'required|string|max:255'`) and the name under which an app keeps a token
  (`TOKEN_KEY = "pref_access_token_v2"`) are no findings.
- The secret scan reads more kinds of projects. New rule `code-secret`: the database password
  and the eight cookie keys of WordPress, the password in `new PDO(…)` and `mysqli_connect(…)`,
  the app key in a Laravel config, and `buildConfigField`, `resValue` and `storePassword` in
  Gradle. Also found now: a key in a property list of an Apple app (`<key>ApiKey</key>` with its
  `<string>`), a token in a Postman collection, `%env API_TOKEN …` in a notebook, and the
  `client_secret` in the form of an OAuth request.
- The secret scan finds a key that any tool takes as a flag (`deploy --token …`,
  `--api-key …`, `--client-secret …`), and one that a call sets (`client.setApiKey("…")`,
  `request.addHeader("X-Api-Key", "…")`, `localStorage.setItem("token", "…")`).
- `env-secret` finds a value in a line that a diff removes (`-DB_PASSWORD=…`).
- Fewer false alarms of the secret scan in Helm charts (`existingSecret: "db-root-password"`),
  Terraform (`password_policy = "mysql-update-policy"`), Android (the test tags and actions
  of a password field, Firebase download links), Go and .NET constants
  (`FieldAWSSecretAccessKey = "aws_secret_access_key"`), GitHub workflows that list the
  names of secrets, Azure VM extensions, translations, `$(<file)`, and tokens of documentation that spell
  the alphabet. A key under such a name is still found.
- Fewer false alarms of `generic-secret` on values that say they are made up
  (`SECRET_KEY="login-session-test-key-32-bytes"`, `"fake-access-token-001"`), on
  `env(OPENAI_API_KEY)` in a Supabase config, and on names of a kind, a source or a prefix
  (`"secretType": "azure_qna_maker_v2_key"`). Made-up values are no finding of `bearer-token`,
  `url-credentials` and `url-query-secret` either. A passphrase made of words is still found, and
  so is a password with the word "test" in it.
- The key of the Cosmos DB emulator, which Microsoft publishes and which is the same on
  every computer, is no finding, like the key of the storage emulator.
- `vefkit scan` and `vefkit archive` no longer slow down on files with many long lines
  of base64 or hex: 12 MB of them took almost 4 seconds, now a fifth of one.
- A file with more than about 5 MB of zeros in a row, such as a disk image, or a tar
  archive with such a gap, no longer ends `vefkit scan` and `vefkit archive` with
  "Maximum call stack size exceeded". One such file stopped the check of all others.
- The secret scan finds a value right after an escape: at the start of a line inside a
  JSON string (`"…\nghp_…"`), after `%0A`, after `=3D` in an e-mail and in colored
  terminal output. The last letter of the escape stood right before the value and hid
  it from most rules. In JSON this happened on a line without an escaped quote.
- A section of the config with a typo (`"secret"` for `"secrets"`) or an option outside
  its section (`"mirror": false` next to `"archive"`) is an error that names the right
  place. Both did nothing before, without a message.
- `vefkit index` no longer takes a heading inside an HTML comment as the title of a
  page, and shortens a title of more than 160 characters.
- `vefkit archive --pull` works on the second of two machines that cloned the same
  empty repository. It said that there was no upstream, and the push was rejected.
- When a push is rejected because another machine pushed first, the message says to
  run `vefkit archive --pull --push`. The note on `"mirror": true` after a pull
  appears only when the run deletes something.
- `vefkit archive` no longer deletes a whole target folder when its source is
  empty, as with a disk that is not connected or a folder that is not synced yet.
  With the default `"mirror": true` such a run removed every file. It now keeps them
  and says so.
- A source that is a symlink or a file is reported as one, and no longer as missing.
  For a source such as `$HOME/notes` the message says that variables are not filled in.
- `vefkit archive` stops before it copies anything when a merge, a cherry-pick or a
  rebase is in progress in the archive repo. Until now the commit failed after the
  copy, or landed in the middle of the rebase, and `archive --pull` aborted a rebase
  you had started yourself.
- A commit made on a detached HEAD is called out, with the command that keeps it.
- `vefkit lint` no longer takes minutes on a crafted line: a very long run of spaces
  in a frontmatter, a heading or a package name, or thousands of `[` or code spans
  in Markdown. The same for a heading in `INDEX.md` titles.
- A pattern with several wildcards, such as `*a*a*a*a*a*b` in a `.gitignore` read by
  `scan --gitignore`, no longer hangs on a long file name.
- `**` in an exclude pattern also matches a file or folder name with a line break in it.
- `vefkit lint`: the column of a broken link whose text is the same as its target,
  such as `[a.md](a.md)`, points at the target.
- Config schema: `toolResultLines` next to `preset` is no longer marked as an error
  in the editor; vefkit always accepted it.
- Secret scan: a shell variable in the password of a URL
  (`postgresql://$DB_USER:$DB_PASSWORD@host`) is no longer reported.
- `vefkit doctor`: the last line counts every note on screen. With a session
  folder open to others and a repo without a remote it said `1 note to look at`
  under two lines marked `!`.
- The hook for the pre-commit framework takes options: `args: [--baseline=ci.json, --]`.
  They were read as file names before, and every commit failed.
- The GitHub Action lists every finding with its file and line in the log and on the
  summary page of the run, with what to do next. The log showed no file names, and GitHub
  keeps only the first 10 annotations of a step, so the rest could not be seen. A run
  that skipped every file now gives a warning, and a run that stops says why in its
  annotation.
- A [baseline](docs/secret-scan.md#adopt-it-in-a-repo-that-already-has-findings) keeps working
  while the repo changes. A finding stays suppressed when its file is renamed, or when
  an update of vefkit reports it under a more exact rule; both came back as new before.
  From a subfolder, `--baseline ../.vefkit-baseline.json` matched nothing and called
  entries of other files resolved. `--write-baseline` now names every finding it accepts
  for the first time, and the hint to rewrite a baseline names the file in use.
- Claude Code sessions: the prompt of a scheduled task and a message from another
  session are shown under their own headings, `!command` under `## Command`, and
  editor notes, side-session events and "Request interrupted" are left out. They
  were shown as typed by the user. Existing pages change on the next run.
- Codex sessions: text that Codex writes as a user message (hook texts, internal
  and external context, plugin recommendations, older warnings) and the tags
  with the local path around an attached image are no longer shown as typed by
  the user; a web search and a generated image get their line as a tool call.
- Secret scan: the access key ID in a presigned S3 download link is no longer an
  `aws-access-key` finding. One session with such links gave hundreds.
- Secret scan: a password in a command that Markdown quotes ends at the backtick
  (`` `mysql -p…` ``), and one in capitals only (`mysql -pSECRET`,
  `curl -u USER:PASSWORD`) is what to fill in and no finding.
- Secret scan: `url-credentials` no longer reports `postgres:postgres@localhost`,
  a user name that is its own password on this computer.
- `vefkit lint`: `skill/broken-link` reads `${CLAUDE_SKILL_DIR}/references/x.md` as
  a file of the skill. It reported every such link as broken, and did not check
  the same path in inline code.
- `vefkit lint`: `skill/vague-description` no longer calls a Chinese, Japanese or
  Cyrillic description vague because it has no English "when",
  `skill/name-mismatch` says what is wrong with a `SKILL.md` directly in
  `skills/`, and `security/pipe-to-shell` leaves out a list of commands
  (`check curl, wget, … | sh`) and a `Net.WebClient` that downloads nothing.
- `vefkit lint`: three false alarms are gone. `skill/broken-link` accepts a script
  that a skill names and the project has (`scripts/release.mjs` at the root),
  `memory/dead-command` stops at a `cd` on an earlier line of the same code
  block, and `security/pipe-to-shell` no longer reports a sentence that only
  names the habit (``never run `curl ... | bash` ``, ``no `curl | bash` ``).
- `vefkit lint`: `skill/broken-link` accepts a file that a build step writes
  from a template next to it (`references/x.md` with `references/x.md.j2`,
  `.jinja`, `.jinja2` or `.tmpl` in the folder), and leaves out
  `scripts/foo.py`, a name that stands for any file.
- Secret scan: a place for the value is no longer taken for one. `url-credentials`
  leaves out variables (`{config.password}`, `$${DATABASE_PASSWORD}`),
  `curl-user-password` leaves out `[PASSWORD]` and `<user:password>`, and
  `api-key-header` and `bearer-token` leave out a setting read by its name
  (`config.EXECUTION_API_KEY`).
- `vefkit lint`: two false alarms found in public repositories are gone.
  `skill/broken-link` leaves out the placeholder of a link in an answer
  template (`[Title](URL)`) and a file named after `Example:`, `Examples:` or
  `e.g.`. `settings/hook-schema` asks for the `hooks` wrapper in a plugin's
  `hooks/hooks.json` only when the file has an event at its top level.
- `vefkit lint`: `memory/dead-command` no longer reports a name that stands for
  several scripts (`pnpm run watch:*`, `npm run build:<target>`), and
  `skill/broken-link` leaves out a numbered file such as `results/thread-N.md`.
- Secret scan: `generic-secret` no longer reports constants and message ids that
  repeat their name (`changePassword: "label.change-password"`), translations in
  Japanese, Chinese, Thai or Khmer, `arn:…` and `urn:…` names, `sha256:…`
  digests, names under a domain, templates with named fields, or the class of a
  tokenizer. In the source of 18 public projects this
  removed about 550 of 1,940 findings.
- `vefkit scan` and `vefkit archive` no longer stop with "Maximum call stack size
  exceeded" at a file with one unbroken run of several million characters, such
  as a signed metadata file. The rest is checked, and the file is listed as not
  fully checked.
- `vefkit archive`: on macOS and Windows, a file renamed only in case (`a.md` to
  `A.md`) was deleted from the archive until the next run. It is now archived
  under its new name.
- `vefkit archive` no longer fails when a file in the source became a folder of
  the same name.
- `vefkit archive` names the files that a `.gitignore` rule in the archive repo
  kept out of the commit. They were counted as copied and never reached git.
- `vefkit archive` in a folder inside a larger repo applies `allowSecrets` to
  the staged files and uses the right area in the commit message.
- `vefkit scan` and `vefkit lint` no longer stop at a folder that lists its
  files but cannot be entered (mode `644`): `scan` lists those files as not
  checked and scans the rest. `vefkit archive` still stops there, with a
  message that names the path instead of a raw `EACCES … lstat`.
- GitHub Action: `-h` written inside a group of short flags (`args: -vh`) is
  refused with the same message as `-h`, instead of failing later with `not
  valid JSON`.
- Secret scan: `generic-secret` no longer reports the name of a header,
  variable or stored secret, or a path to one (`SECRET_KEY_HEADER =
  "x-secret-key-name"`, `secret_name = "prod/db/primary-credentials"`); the
  name must end in such a word and the value must be plain words with no digit.
  `url-credentials` no longer reports the bare word `password` in
  `user:password@host`.
- A config file that cannot be opened is reported as `cannot be read` with the
  system's error code, not as `is not valid JSON`.
- `vefkit init` refuses a folder that contains its archive target or is that
  target, such as `vefkit init .`. `archive` could never run with that config.
- `vefkit scan` lists a folder it cannot enter as not checked. It stopped with
  exit code 3.
- The GitHub Action warns when it found no file to scan, for example because
  `actions/checkout` is missing, and explains an option and value written on
  one line in `args`.
- `vefkit lint`: the frontmatter reader accepts list items that start at the
  margin, a comment after a quoted value, and text that starts or ends on a line
  below its key. `skill/frontmatter` reported them as errors. By @mehmetalikaner in #277.
- `mcp/unpinned-package` reads every `-p`/`--package` of `npx` (a pinned first
  package hid an unpinned second one), and `settings/hook-matcher-ignored`
  treats a matcher of only spaces as empty.

## [0.2.1] - 2026-12-27

### Added

- `vefkit lint`: new rule `settings/ignored-permission` (warning) reports a
  `permissions.defaultMode` that is not a documented mode, or that is `auto` or
  `bypassPermissions` in a project or local settings file, where Claude Code
  ignores it. By @viftode4 in #272.
- `vefkit lint`: `mcp/schema` now checks that a server `timeout` is a number in
  milliseconds and at least 1000, catching seconds written by mistake (closes
  #253). By @daichunghy in #268.
- `vefkit lint`: new rule `skill/listing-truncated` (warning) reports when the
  combined `description` and `when_to_use` text exceeds 1,536 characters (closes
  #254). By @daichunghy in #269.
- `vefkit init --preset <name>` adds a session preset source (`claude-code` or
  `codex`) to the generated config, repeatable and mixable with folders (closes
  #263). By @daichunghy in #270.
- Secret scan detects Sentry auth tokens (`sentry-token`: `sntry`, a letter for the
  kind of token and `_`), such as user and organization tokens.
  By @Kartikey22196 in #271.
- Secret scan detects Azure Storage account keys in connection strings
  (`azure-storage-key`: `AccountKey=` and an 88-character base64 key); the
  published key of the storage emulator is not reported. By @mahabub407 in #258.
- Secret scan detects age secret keys (`age-secret-key`: `AGE-SECRET-KEY-1` and
  58 Bech32 characters). By @mahabub407 in #252.
- `vefkit lint`: new rule `skill/misspelled-field` (warning) reports a
  `SKILL.md` frontmatter field that is at most two characters away from a known
  one, such as `allowed_tools` for `allowed-tools`. Claude Code ignores an
  unknown field without an error, so the misspelling silently does nothing.
  `skill/frontmatter` also reports a `compatibility` text over 500 characters,
  the limit of the Agent Skills specification.
- A `pypi-token` secret rule for PyPI API tokens (`pypi-` followed by 85 or more
  characters), closes #224. By @viftode4 in #232.
- Secret scan detects Grafana service account tokens (`grafana-token`).
  By @miki8013 in #233.
- Secret scan detects Cloudflare API tokens (`cloudflare-token`: `cfk_`,
  `cfut_` and `cfat_`). By @viftode4 in #231.
- Secret scan detects DigitalOcean personal access and OAuth tokens
  (`digitalocean-token`), covering the `dop_v1_`, `doo_v1_` and `dor_v1_`
  prefixes. By @miki8013 in #234.
- Lint rule `mcp/unpinned-package`: a server started with `npx`, `pnpx`, `bunx`
  or `uvx` and a package without an exact version runs whatever was published
  last; the MCP guide on local server security says to install a specific
  version.
- Lint rule `settings/hook-matcher-ignored`: a `matcher` on a hook event
  without matcher support (`Stop`, `UserPromptSubmit` and eight more) is
  silently ignored, so the hook runs on every occurrence.
- A GitHub Action in this repository: `uses: VefkHQ/vefkit@<ref>` runs `scan`
  or `lint`, fails the step on a finding and shows it on its file and line in
  the pull request, redacted. It needs no token (#23).
- `vefkit scan -` reads standard input and scans it, reported as `(stdin)`.
  Input over 10 MB is refused, and nothing is read when no input is piped.
  By @viftode4 in #214.
- `vefkit scan --staged` checks what `git commit` is about to record, not the
  files on disk. The plain git hook in the README is now that one line; the old
  one missed a secret that was staged and then removed only from the file.
  By @mehmetalikaner in #235.
- `vefkit lint` checks the hooks in `.claude/settings.json`: a misspelled event
  or type, a wrong or missing field (`settings/hook-schema`), and a script that
  does not exist (`settings/hook-command-not-found`).
  By @mehmetalikaner in #242.
- A mistyped long option gets a hint, as a mistyped command already does:
  `vefkit scan --exlude=x .` prints `Did you mean "--exclude"?` before the
  usage text. The exit code stays 2. By @viftode4 in #229.
- `vefkit rules --format json` includes each secret rule's `rotate` link, or
  `null` when the rule has none. By @trydavidqix in #248.
- `vefkit help <command>` prints the same usage as `vefkit <command> --help`,
  with the usual hint and exit code 2 for unknown commands. By @trydavidqix in #243.
- Secret scan detects RubyGems.org API keys (`rubygems-key`).
  By @Kartikey22196 in #249.
- Secret scan detects Doppler tokens (`doppler-token`), covering the CLI,
  personal, service (with or without a config name), service account, service
  account identity, SCIM and audit kinds. By @ayamzbalie in #250.
- Secret scan detects crates.io API tokens (`crates-io-token`: `cio` and 32
  letters and digits). By @mahabub407 in #251.
- Two secret rules for what is typed into a shell: `command-password` (a
  password given as an argument to `sshpass -p`, `docker login -p`, `redis-cli
  -a`, or `--password` of `mysql`, `mysqldump`, `mariadb` and `wget`) and
  `api-key-header` (the value of an `X-API-Key` header). Shell variables and
  `--password-stdin` are not findings.
- Secret rule `basic-auth-header`: an `Authorization: Basic` value that is
  valid base64 of `user:password`. The decoded text is never printed; the
  samples that documentation uses are not findings. A value that the check of
  approved commands in a Claude settings file also sees is reported once.
- `command-password` also finds `mysql -pPASSWORD` (and `mysqldump`,
  `mariadb`), `kubectl --from-literal=password=…` for a name that contains
  `password`, `secret`, `token` or `api_key`, and `aws configure set
  aws_secret_access_key`.
- Verbose archive output names the line that stopped JSONL session conversion. By @IrisBud in #260.
- Secret rule `url-query-secret`: a credential in the query string of a URL
  (`?api_key=…`, `access_token`, `auth_token`, `client_secret`, `token`,
  `secret`, `password`). `bearer-token` also reads `Authorization: Token …`.
- `vefkit doctor` notes a branch without an upstream and commits that were
  never pushed, so a scheduled `archive --push` that keeps failing does not go
  unseen. The count uses the local copy of the remote branch; no network call.
- Lint rules `memory/import-depth` (a chain of `@import`s more than four hops
  deep: the files past the limit are not loaded) and `mcp/deprecated-transport`
  (`"type": "sse"` in `.mcp.json`; Claude Code documents SSE as deprecated in
  favour of HTTP).

### Changed

- `generic-secret` no longer reports a digest or an identifier because its name
  contains `secret`, `token` or `password`: hex of a digest's length under a
  name that ends in `hash`, `sha256`, `md5`, `digest`, `checksum` or `fingerprint`,
  and a UUID under a name that ends in `_id` or `Id`. By @mahabub407 in #259.
- `vefkit scan` no longer says "clean" when it read no file (an empty folder,
  or only binary files). It prints `! Secret scan: nothing was checked.` with
  the same counts, and the exit code stays 0 (#228). By @viftode4 in #230.
- The feature request form has optional "Files to touch" and "Done when"
  fields, and CONTRIBUTING.md has a "Filing issues" section with the parts
  every `good first issue` has (#56).
- Issues carry `size: S`, `size: M` or `size: L`, assigned ones `claimed`, and
  the secret rule form adds `secret-rule`. README and CONTRIBUTING link the
  list of small issues nobody has claimed (#57).
- CONTRIBUTING.md: the secret rule walk-through is shorter and a test keeps its
  sample snippet equal to the real one (#52).

### Fixed

- The `github-token` rule finds the stateless GitHub App installation tokens
  (`ghs_APPID_JWT`, about 520 characters) that GitHub rolled out in October
  2026. They contain underscores and dots, so the rule for the 40-character
  form did not match them.
- `vefkit archive` on Windows checks the approved commands in
  `.claude/settings.json` and `.claude/settings.local.json`. The two paths were
  compared with different separators, so the check was skipped there.
- On Windows, a secret URL such as a webhook that is part of a file path is
  masked in error messages. Its slashes were turned, so it was not recognised.
- `security/pipe-to-shell` also reports a download that goes through `tee`
  before the shell (`curl … | tee install.sh | sh`).
- `vefkit doctor` no longer ends with `All good` under a note about unpushed
  commits or a missing upstream (it says `No errors, 1 note to look at.`, exit
  code still 0), and names a detached HEAD instead of asking for an upstream.
- `vefkit lint` recognises `~/.claude/settings.json` as the user settings file
  when the home folder is reached through a symlink, so
  `settings/hook-command-not-found` no longer reports its commands.

### Security

- `archive` never copies the agent login files `.credentials.json` and
  `.codex/auth.json`, and a `!` pattern cannot bring them back. By @ozgurdayanir in #215.

## [0.2.0] - 2026-12-23

`vefkit scan`, `lint`, `doctor`, `index`, `rules` and `completion` are new, and
`archive` turns Claude Code, Codex, Antigravity, OpenCode and Muse Code sessions
into Markdown pages.

### Upgrading from 0.1.0

Run `vefkit archive --dry-run` first and read the lines that start with `-`.

- **Archive files such as `*.tar`, `*.tgz`, `*.bz2`, `*.xz`, `*.7z` and `*.rar` are
  now excluded.** With `mirror` on (the default), copies that 0.1.0 archived are
  removed from the archive on the next run; they stay in the git history. To
  keep them, add for example `"!*.tar"` to `archive.exclude`.
- **More files can block a run.** The scan now also looks at file names, inside
  gzip files, at base64 values and at more token formats, so a run that passed
  with 0.1.0 can stop with exit code `1`.
- **An unknown key in the `archive` section is a config error** (exit code `2`)
  with a suggestion. 0.1.0 ignored it.
- **`!` patterns no longer re-include protected files** (`.env`, `*.pem`,
  `*.key`, `.npmrc`, `.netrc`, `.ssh`, SSH keys, keystores and `.git`); such a
  config is an error.
- **`vefkit.config.mjs` and `vefkit.config.js` need `--config <path>`.** Only
  `vefkit.config.json` is found on its own.
- **When none of the source folders exist, the exit code is `2`** (was `3`).

### Added

- `vefkit scan --write-baseline` writes `.vefkit-baseline.json` (a sorted fingerprint, rule id and path per finding, no secret and no preview); `scan` then reports only findings not in it, counts the suppressed ones and lists entries that no longer match as resolved. `--baseline <path>` reads another file and `--no-baseline` ignores it (#43). By @mehmetalikaner in #210.
- Three short guides in `docs/guides/`: keep Claude Code sessions after 30 days,
  find API keys in transcripts, and check `CLAUDE.md`, `AGENTS.md`, skills and
  `.mcp.json`; linked from the top of the README.
- `npm run bench` times the plan and scan phases on generated data (many small files, few large files, pathological lines), with `docs/performance.md` for the reference numbers and a `Benchmark` workflow that prints the table on pull requests that touch the scanner (#111). By @mehmetalikaner in #205.
- `vefkit-scan` pre-commit hook (`.pre-commit-hooks.yaml`): blocks a commit that stages a secret, scanning only the staged files, with a README section for the pre-commit framework and a plain git hook. By @viftode4 in #202.
- Claude Code skill `skills/vefkit-archive` and a plugin marketplace manifest, so Claude Code can install it with `/plugin marketplace add VefkHQ/vefkit` (#22).
- `docs/threat-model.md`: what vefkit protects, assumes and does not handle,
  with the code and test behind each claim and a table of the open `security`
  issues; linked from the README and SECURITY.md (#108). By @mehmetalikaner in #199.
- `INDEX.md` keeps the entries another machine wrote when two machines share
  one archive, and a deleted file leaves the page. `"index": { "extraFolders" }`
  lists a hand-kept folder. By @viftode4 in #200.
- `vefkit completion <bash|zsh|fish>` prints a tab-completion script for
  commands, flags, `--config` paths and `--format` values. Each command now
  describes its options as data (`Command.options`), and that same data feeds
  both `parseArgs` and the generated script, so a new flag shows up in the
  completions without another edit. By @mehmetalikaner in #201.
- CONTRIBUTING.md: "Add a secret rule in 15 minutes", a step-by-step
  walk-through with the lines to copy, linked from the README (#52).
- `docs/recipes.md`: a Claude Code `SessionEnd` hook that runs `vefkit archive`
  after every session, with a dry-run variant and what a blocked scan looks
  like (#106).
- `docs/recipes.md`: daily runs with cron, launchd and a systemd user timer,
  and what a blocked secret scan looks like in an unattended run. A workflow
  installs each recipe on Ubuntu and macOS runners and waits for the scheduler
  to run it (#5).
- Every lint rule names the document it enforces (`source`), the day it was
  last compared with it (`checkedAt`) and a one-sentence `rationale`; a rule
  without a source does not compile unless it is marked `advisory`. `vefkit
  lint --explain <rule>` prints them, `vefkit rules --lint` lists them, SARIF
  carries the source as `helpUri`, and a weekly workflow lists rules checked
  more than 90 days ago (#72).
- README has an FAQ: how vefkit differs from rsync plus cron, whether anything
  is uploaded, what a found secret does, private remotes, and why `.jsonl`
  transcripts are skipped (#33).
- `docs/comparison.md`: when to use gitleaks, TruffleHog, detect-secrets,
  chezmoi, yadm or gitwatch instead, each with a link to its own documentation,
  and what vefkit does not do (#38).
- Four small example configs in `examples/` (one export folder, several
  projects, raw transcripts, vendor docs with `allowSecrets`), each loaded by a
  test so they cannot go stale (#122).
- Secret rule `sendgrid-key`: `SG.`, 22 characters, a dot and 43 characters (69
  in all, the length SendGrid states for every API key) (#49).
- Secret rule `replicate-token`: 40 characters that start with `r8_`, as the
  Replicate API token documentation describes them (#99).
- Secret rule `openrouter-key`: `sk-or-v1-` followed by 64 lowercase
  hexadecimal characters, the format the OpenRouter authentication reference
  gives (#98).
- Secret rules `curl-user-password` (`curl -u user:password`, `--user
  user:password`) and `bearer-token` (`Authorization: Bearer <token>`, also
  inside a JSON string). A lone user name, shell variables and placeholders are
  not findings, and a token that has its own rule is reported once, by that
  rule (#129).
- Secret rule `aws-secret-key`: an AWS secret access key (40 characters) is
  reported when the line names it (`aws_secret_access_key`,
  `AWS_SECRET_ACCESS_KEY`, `SecretAccessKey`, `secret_access_key`), quoted or
  not. Only the value is redacted (#128).
- `vefkit archive --only <name>` runs only the sources whose `area` or `to` is
  that name; the flag is repeatable. The other sources are not planned,
  scanned, copied, staged or pruned by mirror mode, and the default commit
  message names only the selected areas. A name that matches nothing exits 2
  and lists the valid names (#121).
- `vefkit archive --quiet` (`-q`) for cron and launchd: prints only the `✓
  commit` and `✓ pushed` lines, nothing at all when there are no changes, and
  the full secret report when a run is blocked. `--quiet` with `--verbose` is a
  usage error (#2).
- Source presets: `{ "preset": "claude-code", "to": "claude-code" }` archives
  Claude Code sessions as Markdown from the tool's own projects folder, without
  writing the path by hand. `CLAUDE_CONFIG_DIR` is honoured (empty counts as
  unset, `~` is expanded, a relative value is a config error), and a dry run
  prints the folder that was resolved. `from` and `preset` together are a
  config error (#11, #69).
- `vefkit lint --fix` repairs the findings that have exactly one correct fix
  and reports `fixed N, remaining M`; `--fix --dry-run` prints a unified diff
  and writes nothing. Fixable: trailing whitespace and a missing final newline
  in `SKILL.md` frontmatter (new rule `skill/frontmatter-whitespace`), a skill
  `name` that differs from its folder only by case or `_`, and a byte-identical
  duplicate server in `.mcp.json` (new rule `mcp/duplicate-server`). A file
  that does not parse is never touched (#21).
- `--format sarif` on `vefkit scan`, `vefkit archive` and `vefkit lint` prints
  a SARIF 2.1.0 document for GitHub code scanning and CI dashboards: one result
  per finding with rule, level, file and line, a redacted message and a stable
  `partialFingerprints` value. The output is validated against the SARIF schema
  in the tests; the README has an upload workflow (#41).
- Custom secret rules and `disabledRules`: a top-level `secrets` section in the
  config adds your own patterns (`id`, `description`, `pattern`, optional
  `flags: "i"`) and switches built-in rules off. Invalid ids, duplicate ids,
  patterns that do not compile or that match the empty string are config errors
  that name the field. Every run prints `secret rules disabled: …` when the
  scan is weakened. `vefkit archive` and `vefkit index` read the section;
  `vefkit scan` applies it with the new `--config <path>` option (#40).
- `vefkit lint` security rules for content a reviewer does not see or that runs
  code: `security/invisible-unicode` (zero-width characters, bidirectional
  controls and Unicode tags, with code point and column),
  `security/pipe-to-shell` (`curl … | sh` and similar in hooks, MCP commands
  and Markdown text), `security/risky-env` (`LD_PRELOAD`, `NODE_OPTIONS`,
  `GIT_SSH_COMMAND` and others), `security/html-comment-instructions` and
  `security/remote-instructions` (#42).
- `vefkit lint` rules for `.mcp.json`: `mcp/invalid-json` (with line and
  column), `mcp/schema` (a server without `command` or `url`, a `url` without
  `type`, wrong field types), `mcp/hard-coded-secret` (a credential in `env`,
  `headers`, `args` or any other value, with a `${VAR}` suggestion and a
  redacted preview), `mcp/command-not-found` and `mcp/insecure-url` (#15).
- `vefkit lint` rules for skills: `skill/frontmatter` (missing or unreadable
  frontmatter, no `name` or `description`, description over 1,024 characters),
  `skill/name-mismatch` (not kebab-case, over 64 characters, or different from
  the folder name), `skill/vague-description`, `skill/broken-link` and
  `skill/too-long` (body over 500 lines). The limits follow the Agent Skills
  specification; frontmatter is read by a small built-in reader, with no YAML
  dependency (#14).
- `vefkit lint` rules for `CLAUDE.md`, `CLAUDE.local.md` and `AGENTS.md`:
  `memory/broken-reference` (an `@path` import or relative link to a missing
  file), `memory/too-long` (over `maxLines`, default 400), `memory/no-secrets`,
  `memory/duplicate-heading` and `memory/dead-command` (an npm script the
  nearest `package.json` lacks). Findings carry a 1-based line and column, and
  each rule can be switched off under `lint.rules` (#13).
- `vefkit archive --format json` and `vefkit scan --format json` print exactly
  one JSON document on stdout and no progress lines, for scripts and CI.
  Previews stay redacted, errors stay text on stderr, exit codes are unchanged,
  and an unknown `--format` value is a usage error. The shapes are documented
  in the README section "JSON output" (#19).
- `vefkit lint` checks the files that steer coding agents: `CLAUDE.md`,
  `CLAUDE.local.md`, `AGENTS.md`, every `SKILL.md`, every `.mcp.json` and the
  settings and Markdown files below a `.claude` folder. It reports file, line,
  rule and message as text or as one JSON document (`--format json`), exits `1`
  on an error finding or above `--max-warnings <n>`, and reads an optional
  `lint.rules` config to switch a rule off or change its severity. The first
  rule, `no-secrets`, applies the archive secret rules to these files (#12).
- README section "Keep your archive private": a short checklist to go through
  before the first push, linked from the quickstart (#105).
  By @ozgurdayanir in #183.
- `vefkit rules` lists the built-in secret rules as aligned text, or as JSON
  with each rule's pattern (`--format json`). By @mydd7 in #65.
- `vefkit init --force` overwrites an existing JSON config and leaves
  JavaScript configs alone. `init` now hints when the folder is not a git repo yet.
  By @mydd7 in #64.
- `vefkit index` writes a browsable `INDEX.md` at the archive root, grouped by
  area with the newest entries first. Use `vefkit archive --index` to include
  it in the same commit as the archived files (#110). By @okanerturan in #175.
- `vefkit archive --pull` runs `git pull --rebase` in the archive repo before
  planning, so a second machine sees the files the first one pushed. A repo
  with no upstream is reported and skipped. Uncommitted changes in the target
  folders or a rebase conflict abort the pull, change nothing and exit `3`
  with a message naming the repo and what to do; `--dry-run --pull` only says
  that it would pull. Mirror mode's caveat (a pulled file that is not in this
  machine's sources is deleted) is documented under "Two machines" in the
  README (#134). By @OussamaBouali88 in #174.
- `vefkit archive` converts Antigravity transcripts and selected OpenCode 2.x
  and Meta Muse Code CLI exports to Markdown. Set `sessionFormat` on each
  Markdown source. Existing Claude Code configs keep working. By @okanerturan in #176.
- `vefkit archive` reports session coverage per Markdown source, counts
  partial sessions and warns when earlier messages change or disappear.
  Text and JSON reports separate skipped conversions from excluded files.
  Use `--dry-run` to check before writing. With `--quiet`, rewrite warnings
  still list the affected pages. By @okanerturan in #195.
- `vefkit doctor --sessions` locates Antigravity, OpenCode, Muse Code, Claude
  Code, Codex, Cursor and Gemini CLI session files without reading their contents.
  Use `--home <folder>` to check a mounted backup. By @okanerturan in #170.
- Document Claude Code's transcript retention period and how to keep selected
  JSONL sessions after cleanup (#37). By @okanerturan in #168.
- Secret scan now includes official vendor rotation/revocation links (`rotate`)
  on built-in provider rules, printed once per rule after findings in both
  `vefkit archive` and `vefkit scan` (#139). By @AmmarJamil23 in #167.
- `vefkit scan --gitignore` adds each scanned folder's root `.gitignore`
  patterns to that folder's excludes, counting those files as
  `ignored by .gitignore` in the skipped summary. It is off by default, since
  an ignored file can still hold a live secret. Only the root ignore file is
  read (not nested or global ones), no git command runs and no git repo is
  needed, a file named directly as a path is always scanned and an explicit
  `-e` wins over a `.gitignore` line. Patterns reuse the `exclude` matcher
  (`*`, `**`, trailing `/`, leading `/`, `!`, last match wins); character
  classes and backslash escapes are unsupported, so those lines are ignored
  and reported with `--verbose`. Protected credential files are always scanned,
  whether a `.gitignore` line names them directly or ignores the folder holding
  them, while `.git` metadata is never walked. Only 1 MB of `.gitignore` is read;
  a larger or unreadable one is not applied and is reported in the output
  (#140, #155). By @OussamaBouali88 in #155.
- `vefkit archive` takes a lock in the archive repo's git directory, so two
  runs never copy or commit in the same repo at once. A second run exits `3`
  with "another vefkit archive is running"; a dead or day-old lock is replaced (#109).
- `archive --push` names the fix when there is no remote or no upstream, and says the commit is saved locally (#102).

- Secret scan now detects Discord webhook URLs (`discord-webhook`), redacting
  only the token portion (#100). By @AmmarJamil23 in #157.
- `vefkit init <folder>...` writes a config with those folders as sources, so
  `vefkit archive --dry-run` works right after it. Folders inside the home
  directory are written as `~/...`. Without arguments `init` behaves as before.
- `vefkit scan [path...]` runs the secret rules on any folder or file, with no
  config file and no git repo. Same report as the archive block, `--exclude`
  can be repeated, exit code `1` on findings. Symlinks are never followed;
  binary and unreadable files are reported as skipped. Files that could not be
  checked for secrets (a corrupt or oversized gzip) are listed by name, and the
  run does not print "clean" while any file is unchecked.
- `vefkit doctor` checks the setup before the first run: Node version, git,
  the config file, the archive repo and every source folder, one line per
  check with a hint for each problem. Exit code `1` when a check fails. It
  changes nothing and accepts `--config` (#30).
- Set `sessions: "markdown"` on a source to archive Claude Code transcripts
  as readable pages with a project index and configurable tool result excerpts
  (#68). By @okanerturan in #169.
- `vefkit` now suggests the closest command on a typo: `vefkit archvie` prints
  `Did you mean "archive"?` before the help, when the edit distance is at most
  2 or at most a third of the typed length (#101). By @OussamaBouali88 in #154.

- A JSON Schema for `vefkit.config.json` (`schema/vefkit.config.schema.json`,
  shipped in the package). `vefkit init` writes a `$schema` line that points to
  it, so editors offer completion and inline errors. The line is optional and
  vefkit never fetches the schema (#10).
- `secrets.allowPatterns` in the config: a finding whose value matches one of
  the regular expressions is dropped. A built-in filter also drops tokens that
  are clearly documentation samples (`AKIAIOSFODNN7EXAMPLE`, `PLACEHOLDER`,
  `YOUR_`, eight `x` in a row). `scan` and `archive` print how many findings
  were let through, and both JSON documents carry it as `suppressed`
  (#70). By @mehmetalikaner in #207.
- `archive` reads Codex sessions: `sessionFormat: "codex"` turns each `rollout-*.jsonl` into a Markdown page (prompts, replies, one line per tool call), and the `codex` preset archives `$CODEX_HOME/sessions` (default `~/.codex/sessions`). Unknown or broken lines are skipped, `.jsonl.zst` files are skipped and counted (#196). By @mehmetalikaner in #209.
- Secret scan now detects GitLab access tokens (`gitlab-token`): personal,
  project, group and impersonation tokens (#48).
  By @ozgurdayanir in #184.
- The secret scan looks inside base64: values of 24 or more characters are decoded (`archive.decodeDepth`, default 1, up to 3; 0 is off) and the decoded text is scanned with the same rules, reported on the original line as "inside base64". Payloads of `data:image/`, `data:audio/` and `data:video/` URLs and values that are not UTF-8 text are skipped, a value that `base64` wrapped over several lines (76 or 64 columns) is joined first and reported on its first line, the sample filter and `allowPatterns` apply to decoded text too, and a file that reaches the 8 MiB decode limit is listed as not fully checked instead of clean (#73). By @mehmetalikaner in #211.
- `.github/workflows/scorecard.yml` runs OpenSSF Scorecard weekly and on pushes to `main`; results appear under Security → Code scanning (#86). By @mehmetalikaner in #204.
- Secret rule `huggingface-token`: `hf_` followed by 34 or more letters and
  digits (#47). By @ozgurdayanir in #212.
- `vefkit scan` and `vefkit archive` check the `permissions.allow` entries in
  `.claude/settings.local.json` and `.claude/settings.json`, treating each
  approved command as its own scan unit. A command that embeds a credential is
  reported by its key path (for example `permissions.allow[0]`) and a digest of
  the matched value, with the value redacted; environment-variable and
  placeholder references are skipped, `vefkit-allow` inside an entry accepts a
  known false positive, and values already reported by another rule are not
  repeated. The check honours `archive.exclude`, `secrets.disabledRules`
  (`"claude-permission-allow"`) and `secrets.allowPatterns`, and the finding
  appears in JSON (`entry`) and SARIF (`claude-permission-allow` rule). The
  command itself is never printed and the settings files are only read (#171).
  By @OussamaBouali88 in #172.
- Secret rule `groq-key`: `gsk_` followed by 52 letters and digits (#97). By @OussamaBouali88 in #213.

### Changed

- Dependabot no longer proposes major updates of `@types/node`: vefkit supports
  Node 20, and newer types describe APIs that Node 20 does not have.
- `memory/duplicate-heading` and `skill/frontmatter-whitespace` are advisory
  (no vendor document behind them) and now off by default; give them a severity
  under `lint.rules` to keep them (#72).
- Release notes: `.github/release.yml` groups merged pull requests by label and
  leaves out bot accounts, and the entries under "Unreleased" that came from a
  pull request name their author (#53).
- An "Add a secret rule" issue form, and an "Adding a secret rule" section in
  CONTRIBUTING.md that walks through `npm-token` (#25).
- A dev container (`.devcontainer/devcontainer.json`, official Node 22 image,
  `npm ci` on create) and a "Develop in a Codespace" note in CONTRIBUTING.md
  (#60).
- A first issue gets one short welcome comment
  (`.github/workflows/welcome.yml`, `actions/first-interaction` pinned to a
  commit). First pull requests are not greeted: that needs
  `pull_request_target`, which the Actions policy of the repository refuses
  (#59).
- A new workflow installs the packed tarball into an empty folder on Debian 12,
  Ubuntu 22.04, Alpine, macOS and Windows (Node 20 to 24) and through `npx`,
  runs `vefkit --version` and a dry run, and fails if the install pulls in any
  other package (#71).
- CI runs the README quickstart end to end against the packed tarball
  (`scripts/quickstart-smoke.sh`): install, `vefkit init`, a dry run, a commit,
  and a run blocked by a fake token. The script also fails when the install
  line in the README does not name the package in `package.json` (#118).
- CI fails a pull request that changes a file under `src/` without a line in
  `CHANGELOG.md`, and says what to add. `changelog: none` on a line of its own
  in the pull request description skips the check (#144).
- Dependabot opens weekly update pull requests for the GitHub Actions the
  workflows use and for the development dependencies (#32).
- CI prints what `npm pack` would publish and fails when anything outside
  `dist/`, `schema/`, `README.md`, `LICENSE` and `CHANGELOG.md` is in the
  package, or when the built CLI is missing (#31).
- README states the limit of the `generic-secret` rule: at most 64 characters
  of a key name on each side of the keyword. Boundary tests pin it down (#136).
- Portable output: every path vefkit prints or writes in a report (`--format
  json` included) uses `/` on every operating system. A file that is not valid
  UTF-8 and has no UTF-16 BOM (Latin-1, for example) is counted as skipped with
  the reason `not text` in the scan summary instead of passing as scanned; a
  token in it is still reported. `vefkit archive` lists such a file with the
  ones archived without a full scan (#74).
- Package metadata: expanded the npm `keywords` (adding
  `claude-code`, `ai-agents`, `secret-scanning`, `secrets`, `session-archive`,
  `developer-tools`, `agents` and `zero-dependency`) and pointed `homepage` at
  the repository instead of the README anchor. By @OussamaBouali88 in #151.
- **Breaking:** some files are now hard excludes that no config can override:
  `.git` entries (a folder *or* a worktree/submodule gitfile), `.env`/`.env.*`
  (except `.env.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa*` and
  `id_ed25519*`. This is a breaking change for configs that used to re-include
  a protected file with a `!` pattern (for example `!*.pem`): those configs now
  fail with a config error instead of archiving the file. Protected files are
  marked `protected` in verbose output. Hard excludes apply to `vefkit archive`
  only; `vefkit scan` keeps looking at those files. By @OussamaBouali88 in #113.
- `vefkit archive` now stops with a configuration error (exit code `2`, was `3`)
  when none of the source folders exist. The message names the config file,
  lists the missing folders once, points out an unedited `vefkit init` starter
  config and says what to edit. No git command runs in that case.

### Fixed

- Two `vefkit archive` runs can no longer both hold the archive lock after a
  stale lock is taken over: the takeover is serialized by a second lock file
  (`vefkit.lock.takeover`). By @viftode4 in #206.
- `vefkit archive` and `vefkit index` recognize their generated Markdown
  after Git checks it out with CRLF line endings. A change of line endings
  alone leaves the files untouched. By @okanerturan in #194.
- `npm test` passes on a fresh clone again: the test of
  `scripts/stale-rules.mjs` no longer needs a build first.
- Claude Code session pages no longer show slash-command wrappers, local
  command output and background task notices as things the user typed. A slash
  command is one line under `## Command` (for example `/clear`), the rest is
  left out, and a session that starts with a command is listed in the index by
  the first real prompt (#181).
- The `generic-secret` rule no longer reports a value that points at a secret
  instead of being one: a file path, a URL without credentials, a `${VAR}`
  reference or an upper-case variable name. Keys such as `apiKeyHelper`,
  `token_endpoint` or `private_key_path` in agent settings files no longer fail
  `vefkit scan` or block an archive run; a real quoted secret next to the same
  key is still found (#179).
- Antigravity session pages keep the surrounding conversation when a message
  may contain editor context. A note marks each omitted message (#178).
  By @okanerturan in #193.
- Claude Code session pages leave out the `<system-reminder>` blocks the
  harness injects into user messages (instruction files, memory, environment
  notes). They were archived as user text and became the "First prompt" in
  `INDEX.md` of sessions that start with one.
- Two `sources[].to` folders that differ only in letter case or Unicode form
  (`Notes` and `notes`) are now a config error. On macOS and Windows they are
  one folder: the commit failed, and with `mirror: true` the next run made each
  source delete the other's archived files.
- A `vefkit.config.json` saved as UTF-8 with a BOM (Windows Notepad, PowerShell
  redirects) loads instead of failing with "is not valid JSON".
- Unknown keys in `archive` and `archive.sources[]` are now a config error with
  a `did you mean` hint, instead of being silently ignored. By @mydd7 in #62.

### Security

- `vefkit index` and `vefkit archive --index` no longer hang on an `INDEX.md`
  that holds a malformed entry with many encoded brackets (`%28`).
- `vefkit scan` no longer says "clean" when it did not look inside a file: a
  file over 10 MB and a file or folder it cannot read are listed under "Not
  checked for secrets", and the JSON `status` is `unchecked`. The exit code is
  unchanged.
- The secret scan finds more spellings of a token: with invisible characters in
  it, with JSON, URL or HTML escapes, broken over up to four lines, or in a
  backtick string (`` apiKey = `…` ``). The `vefkit-allow` markers count only as
  whole words, so text that merely contains one no longer switches the scan off
  for that line. Reported by @mehmetalikaner.
- A secret finding shows at most the rule's fixed public prefix (`ghp_`,
  `AKIA`, `sk-ant-`, `sk-or-v1-`, `r8_`, `SG.`, …) followed by
  `******** (N chars)`; generic and custom rules show only the length. Config
  and git error messages mask secrets in paths and messages before printing, so
  text, JSON and SARIF output, including `--verbose` and `--dry-run`, never
  reveal more of a secret than its fixed prefix (#79).
- File names are printed on one line with control characters shown as visible
  escapes (`\n`, `\x1b`, `\u2028` and so on) in the output of `vefkit scan`,
  `vefkit archive` and `vefkit lint`. A name with a line break or a terminal
  escape sequence could forge a line such as `✓ Secret scan: clean.` or hide
  its own finding. Copying is unchanged: the file keeps its real name in the
  archive (#180).
- `vefkit archive` checks file and folder names with the secret rules. A token
  in a name (an export called after its key, a pasted URL as a folder) was
  committed and pushed without a finding. Such a run is now blocked before the
  plan is printed, and the name is shown masked.
- `vefkit-allow` and `vefkit-allow-next-line` are ignored in generated session
  pages and their indexes. Transcript text is written by the agent, tools and
  fetched pages, so a marker in it could exempt a credential on the same or the
  next line from the scan. Markers in ordinary notes work as before.
- git treats every archive path literally. A `sources[].to` such as `p*` or
  `:(top)` was read as a git pathspec, so `vefkit archive` could stage and
  commit files outside the configured target folders.
- A file that looks binary is no longer exempt from the secret rules. One NUL
  byte, or UTF-16 text without a BOM, used to make `vefkit scan` report the
  file as clean and let `vefkit archive` commit it with only a notice. The
  readable bytes are now checked, a token in them blocks the run, and the file
  is still listed as not fully scanned.
- Symlinks are never followed, on either side. Source-side symlinks stay skipped
  and are now counted on the plan line beside excluded files. Before any copy or
  mirror deletion, vefkit `lstat`s every existing path component below the
  archive repo root and stops with exit code `3` if one is a symlink, naming the
  link to remove; nothing is written or deleted through it (#77). By @OussamaBouali88 in #173.
- **Breaking:** `.npmrc`, `.netrc`, `*.keystore` and `.ssh` are now hard excludes,
  so a `!` pattern in `archive.exclude` can no longer re-include them. A source
  whose path contains a `.git` or `.ssh` folder at any depth is a config error,
  and on Windows the names `.git.` and `.git ` (trailing dot/space) are treated
  as `.git`. Hard excludes still apply to `vefkit archive` only; `vefkit scan`
  keeps looking at these names. By @OussamaBouali88 in #149.
- Gzip files are scanned inside: `notes.md.gz` with a token in it blocks the
  run like a plain file would. Unpacking stops at `archive.maxFileSize`; a
  larger or corrupt gzip, and any binary file, is archived with a notice that
  it was not scanned, listed in the run output (with `--verbose`, file by
  file). Archive formats (`*.tar`, `*.tgz`, `*.bz2`, `*.xz`, `*.7z`, `*.rar`)
  are now in the built-in excludes. By @viftode4 in #137.
- Release workflow for npm trusted publishing (GitHub OIDC): versions are
  published from GitHub Actions with no stored npm token, and npm attaches a
  provenance statement that links the package to the commit and workflow run
  that built it. `docs/releasing.md` describes the process and how to check a
  published version. Takes effect with the first release made through it (#84).
- **Breaking for JavaScript configs:** `vefkit.config.mjs` and
  `vefkit.config.js` are no longer picked up from the current folder, because
  loading them runs their code. Pass the file with `--config <path>` to use
  it. Only `vefkit.config.json` is discovered automatically; when a JavaScript
  config is found instead, the error says so and shows the flag.
- The `generic-secret` and `url-credentials` rules no longer take quadratic
  time on long lines of repeated text (a 60 KB line took several seconds).
  A key name is matched with at most 64 characters before and after the
  keyword, a URL scheme with at most 31. By @viftode4 in #135.

## [0.1.0] - 2026-12-19

First version. One command, `vefkit archive`.

### Added

- `vefkit archive`: copy configured source folders into a git archive repo and
  commit with an `<area>: <what>` message. Sources are never modified.
- Secret scan in front of every commit: 13 rules (cloud and AI provider keys,
  tokens, private keys, JWTs, URL passwords, hard-coded assignments). A finding
  blocks the run before anything is copied and reports file, line and rule with
  the value redacted. `vefkit-allow` on a line accepts a false positive.
- Built-in excludes for env files, keys, `node_modules`, build output, video and
  audio, raw `.jsonl` transcripts and files over 10 MB; extendable with
  gitignore-like `exclude` patterns, including `!` re-includes.
- `--dry-run`, `--push`, `--message`, `--config`, `--verbose`.
- Mirror mode (default on) removes archive files whose source is gone.
- `vefkit init` writes a starter `vefkit.config.json`.
- Config as `vefkit.config.json`, `.mjs` or `.js`, with one top-level key per command.
- Secret scan: detect Twilio API key SIDs (`twilio-key` rule).
- Secret scan: detect Telegram bot tokens (`telegram-bot-token` rule).
- `vefkit-allow-next-line` marker to suppress secret scan findings on the
  following line only (without allowing its own line).
- `archive.allowSecrets`: patterns for files that are archived without a secret
  scan, for false positives in files you cannot edit. Each run lists the files
  that skipped the scan.
- `vefkit archive` prints a one-line breakdown of skipped files by reason
  (most common first, at most four) unless `--verbose` is set.

### Fixed

- Archive copies normalise file modes: `0644` by default and `0600` for private
  source files, so executable bits are never recorded in git.
- Secret scan: UTF-16 files with a BOM are decoded instead of being skipped as
  binary, a UTF-8 BOM is stripped, and lone `\r` line endings give the same
  findings and line numbers as `\n`.
