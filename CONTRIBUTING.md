# Contributing to vefkit

Thanks for helping. vefkit is small on purpose, so most contributions are an
afternoon of work: a secret rule, a flag, a doc recipe. Issues labelled
[`good first issue`](https://github.com/VefkHQ/vefkit/labels/good%20first%20issue)
are scoped for that, with acceptance criteria and pointers into the code.
Every issue has a size label: `size: S` is about an hour, `size: M` an
afternoon, `size: L` several days (talk to the maintainer first). The list of
[small issues nobody has claimed](https://github.com/VefkHQ/vefkit/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22+label%3A%22size%3A+S%22+-label%3Aclaimed)
is the quickest way in; the
[bigger ones that are free](https://github.com/VefkHQ/vefkit/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22+-label%3Aclaimed)
have a reproduction and a checklist too. When you are assigned to an issue the maintainer adds
the `claimed` label, and removes it again if you hand the issue back. You
can also browse the [public roadmap board](https://github.com/orgs/VefkHQ/projects/2)
and filter by **Priority** and **Size** to find something to work on.

## Setup

You need Node 20 or newer and git. [Fork the repository](https://github.com/VefkHQ/vefkit/fork)
on GitHub first, then clone your fork (you cannot push to the main repository):

```bash
git clone https://github.com/<your-user>/vefkit.git
cd vefkit
npm install
npm test          # type-checks, then runs the suite
npm run build     # emits dist/
node dist/cli.js --help
```

### Develop in a Codespace

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/VefkHQ/vefkit)

The repository has a dev container (`.devcontainer/devcontainer.json`): the
official Node 22 image, with git, and `npm ci` run for you. Open a Codespace,
wait for the setup to finish, then run `npm test`.

After a build, `sh scripts/quickstart-smoke.sh` packs the package, installs the
tarball into a temporary folder and follows the README quickstart with it. CI
runs the same script; it does not touch your home directory or git config.

The repo ships an `.editorconfig`, and line endings are LF on every platform,
so please don't let git convert them to CRLF.

To try your build against real folders without touching anything, make a
scratch archive repo, point `init` at a folder that exists, and use `--dry-run`:

```bash
mkdir /tmp/archive && cd /tmp/archive && git init
node /path/to/vefkit/dist/cli.js init ~/Documents/some-notes
node /path/to/vefkit/dist/cli.js archive --dry-run --verbose
node /path/to/vefkit/dist/cli.js scan ~/Documents/some-notes   # the scan on its own
```

## Where things live

| Path | What |
| --- | --- |
| `src/cli.ts` | entry point, dispatches to a command |
| `src/commands/` | one file per subcommand, registered in `index.ts` |
| `src/config.ts` | config loading and validation |
| `schema/` | JSON Schema for `vefkit.config.json`; keep it in step with `src/config.ts` (a test checks) |
| `src/archive/exclude.ts` | built-in excludes and pattern matching |
| `src/archive/secrets.ts` | secret rules and the scanner |
| `src/archive/sync.ts` | plan and apply the copy |
| `src/archive/run.ts` | the archive flow: plan, scan, copy, commit |
| `test/` | `node:test` suites, one per module |
| `docs/` | the reference pages and guides; `demo.tape` and `demo-setup.sh` re-record the README `demo.gif` |
| `scripts/` | helpers for CI and releases; not part of the published package |
| `docs/releasing.md` | how a version is published (maintainer) |

## Ground rules

- **No runtime dependencies.** vefkit installs in a second and has nothing to
  audit. If a change seems to need a package, open an issue first.
- **Sources are read-only.** Nothing in `archive` may write to, or delete from,
  a source folder.
- **A secret is never printed or committed**, including in tests. Build fake
  tokens at runtime from pieces (see `RULE_SAMPLES` in
  `test/helpers/secret-samples.ts`).
- **Every behaviour change comes with a test** and, if users can see it, a line
  in `CHANGELOG.md` under "Unreleased" and an update to the README or its page in `docs/`. End the
  CHANGELOG line with your handle and the pull request, for example
  `By @you in #123.`, so the release notes can credit you. CI fails a pull
  request that changes `src/` without touching `CHANGELOG.md`
  (`scripts/check-changelog.mjs`); for a change users cannot see, such as a
  refactor, put `changelog: none` on a line of its own in the description.
- TypeScript is `strict`. No `any`, no `// @ts-ignore`.
- **Pin every GitHub Action to a full commit SHA**, with the version in a trailing
  comment, for example `uses: actions/checkout@<40-character SHA> # v4.4.0`.

## Adding a lint rule

A lint rule enforces something a vendor document or a specification says. The
rule type in `src/lint/types.ts` makes that explicit, and a rule that leaves it
out does not compile:

- `source`: the URL of the document the rule enforces (Claude Code docs, the
  Agent Skills specification, the MCP specification, an RFC). Link the official
  page, not a blog post or another linter.
- `checkedAt`: the day you read that page and compared the rule with it, as
  `YYYY-MM-DD`. Do not copy the date from another rule.
- `rationale`: one sentence on why the rule exists.

If no document says what the rule checks, it is style advice: set
`advisory: true` instead of `source` and `checkedAt`. An advisory rule is off
by default. Add a fixture folder under `test/fixtures/lint/` with a `pass` and
a `fail` project, a row in the README table, and a CHANGELOG line. A weekly
workflow lists rules whose `checkedAt` is older than 90 days; when you re-read
a source, update the date in the same pull request as any change to the rule.

## Add a secret rule in 15 minutes

A new rule is the smallest useful change. To ask for one instead, use the "Add
a secret rule" issue form. This walk-through uses the existing `npm-token`
rule; replace `npm` with your service in every step.

1. **Find the format.** Open the vendor's own documentation of the token
   (prefix, length, characters) and link it in the pull request. Another
   scanner's regex is not a source.
2. **The rule**, in `src/archive/secrets.ts`: add an object to `SECRET_RULES`,
   above `curl-user-password`. Order matters: specific rules come first.
   Pick an `id` that `vefkit rules` does not list yet.

   ```ts
   {
     id: "npm-token",                      // kebab-case, shown in the report
     description: "npm access token",      // shown next to the finding
     regex: /\bnpm_[A-Za-z0-9]{36}\b/g,    // g is required; \b stops a match inside a longer word
     rotate: "https://www.npmjs.com/settings/tokens", // where the user revokes it
   },
   ```

   Add `group: 1` only when the secret is one capture group of a longer match
   (see `aws-secret-key`). If the token can end in `-` or `_`, `\b` does not
   work at the end; use a lookahead such as `(?![A-Za-z0-9_-])`.
3. **The samples**, in `test/helpers/secret-samples.ts`: add an entry to
   `RULE_SAMPLES` under the same id.

   ```ts
   "npm-token": {
     match: ["npm" + "_" + rep(MIXED, 36)],
     noMatch: ["npm" + "_" + rep(MIXED, 35), "pypi-" + rep(MIXED, 36), UUID],
   },
   ```

   `match` must give exactly one finding of your rule; `noMatch` needs at
   least two look-alikes that give none: the right prefix with the wrong
   length, another vendor's prefix, a UUID or a git SHA. Every sample is put
   together when the test runs, so no file holds a string that looks like a
   live token. `rep(MIXED, 36)` gives 36 letters and digits.
4. **The property and redaction tests**: add the same sample to `buildSamples` in
   `test/scanner-properties.test.ts`:
   `"npm-token": { text: "npm" + "_" + rep(MIXED, 36) },`
   and in `test/redaction.test.ts`:
   `"npm-token": whole("npm" + "_" + rep(MIXED, 36)),`
5. **The docs**: add the service to the "Detected:" sentence in `README.md`,
   and a line under "Unreleased", "Added" in `CHANGELOG.md`, with your handle
   and the pull request number once you have it:
   `- Secret scan detects npm access tokens. By @you in #123.`
6. **Run `npm test`.** A test over `SECRET_RULES` names your rule's id when a
   sample is missing or does not behave as claimed. Title the pull request
   `secrets: detect npm access tokens`.

No real token appears anywhere: not in code, tests, the issue or the pull
request text. If you need to show one, show its shape (`npm_` + 36 characters).

## Commit style

`<area>: <what>`, imperative, lower case, no trailing period. The area is the
part of the tool you touched.

```text
archive: add --quiet flag
secrets: detect GitLab personal access tokens
config: reject unknown keys
docs: add launchd recipe
ci: run tests on windows-latest
```

Keep commits focused; a PR may have several.

## Pull requests

1. Comment on the issue you are taking and mention the maintainer
   (@bycorekci). The first person to ask is assigned, so two people do not do
   the same work. Please hold one or two issues at a time; if you change your
   mind, say so in the issue and it is free again.
   For anything without an issue, open one first and wait for a quick "yes".
2. In your fork, branch from `main`: `git checkout -b archive/quiet-flag`.
3. Make the change. Run `npm test`.
4. Push the branch to your fork and open the PR against `VefkHQ/vefkit` `main`.
   Fill in the template and put `Closes #12` in the PR description, so the
   issue closes when the PR is merged.
5. CI must be green. On your first pull request CI waits for a maintainer to
   approve the run; that is a security setting, not a problem with your change.
6. A maintainer reviews, usually within a few days.
   Small follow-up fixes go on the same branch; no force-push needed, we squash on merge.

Merged contributors are added to the Contributors list in the README by the
maintainer at release time, and thanked by handle in the release notes.

## Reading a failing Scorecard check

The `Scorecard` workflow runs [OpenSSF Scorecard](https://github.com/ossf/scorecard)
on `main` every week and on every push to `main`, and lists what it finds under
Security -> Code scanning. Each alert is one check, such as Pinned-Dependencies
or Token-Permissions, and its text says which file and line to change. The
[checks reference](https://github.com/ossf/scorecard/blob/main/docs/checks.md)
explains each check and how to fix it. Scorecard does not run on pull requests,
so a failing check is never a reason a PR is blocked.

## Reporting bugs and ideas

Use the issue templates. For a bug, the output of the command with `--verbose`
and your config (with private paths renamed) is usually enough. Questions and
loose ideas fit better in [Discussions](https://github.com/VefkHQ/vefkit/discussions).

Security problems do not go in public issues: see [SECURITY.md](SECURITY.md).

## Filing issues

An issue labelled `good first issue` is written so that someone new can start
without asking. Its body has these parts, in this order:

1. **Outcome**: one or two sentences on what changes for the user.
2. **Files to touch**: paths, with the function or section name.
3. **Test to copy**: the existing test closest to what is needed.
4. **Checklist**: the acceptance criteria as checkboxes.
5. **Not in scope**: what a pull request for it should leave alone.
6. **Done when**: one sentence that can be checked.
7. **Size**: S (about an hour) or M (an afternoon).
8. The claim footer that says how to get assigned.

Work that is bigger than M gets `help wanted` instead of `good first issue`.
The feature request form has optional "Files to touch" and "Done when" fields
for people who already know where a change would go.

## Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).
