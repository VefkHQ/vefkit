# How vefkit compares

vefkit copies folders of work output into a git repo, scans what it is about
to copy, and commits. Other tools do one of those jobs in more depth. Statements
about them come from their own documentation, checked on 22 December 2026.

| Tool | Use it when | Use vefkit when |
| --- | --- | --- |
| [gitleaks](https://github.com/gitleaks/gitleaks), [TruffleHog](https://github.com/trufflesecurity/trufflehog) | you need to scan git history, or to check whether a found credential is live | you want the scan built into a copy-and-commit step |
| [detect-secrets](https://github.com/Yelp/detect-secrets) | you want a baseline of known findings in an existing code base | you are filling a new archive and want nothing secret to enter it |
| [chezmoi](https://www.chezmoi.io/what-does-chezmoi-do/), [yadm](https://github.com/yadm-dev/yadm) | you manage dotfiles across machines | you archive work output, not configuration |
| [gitwatch](https://github.com/gitwatch/gitwatch) | you want every file change committed as it happens | you want a scan before the commit |

**gitleaks** detects secrets in git repositories (through `git log -p`),
directories, files and standard input, and supports a baseline.

**TruffleHog** scans git history and many other sources, such as GitHub
organisations, S3 buckets and Docker images, and can verify a credential
against the provider.

**detect-secrets** is built around a `.secrets.baseline` file that you create
and audit. By design it looks at current files and diffs instead of the whole
history. It has entropy-based detectors and optional verification.

**chezmoi** and **yadm** manage personal configuration files across machines.
Both can encrypt files; chezmoi also reads secrets from password managers.

**gitwatch** watches a file or folder and commits each change, with an optional
push. Its README does not mention a secret scan.

## What vefkit does not do

- It does not scan git history. It checks the files it is about to copy and the
  bytes it is about to commit.
- It has no entropy analysis. Rules match known token formats and
  `key = "value"` assignments.
- It does not verify credentials. It never contacts a provider.
- It does not encrypt anything. Keep the archive repo private.

If you need one of those, run the tool that does it next to vefkit: for
example gitleaks or TruffleHog on the archive repo's history.
