# Security Policy

vefkit stands between people's files and a git history, so we take reports
about it seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Use the repository's private report
form: **Security → Report a vulnerability**, or go straight to
<https://github.com/VefkHQ/vefkit/security/advisories/new>. The report stays
private and is attached to a draft advisory.

If you cannot use the form, email **collaboration@vefkmedia.com** instead.

Either way, include:

- what the problem is and what it lets someone do
- steps to reproduce, or a proof of concept
- the vefkit version (`vefkit --version`), Node version and OS

You will get an answer within 5 working days. We will agree on a fix and a
disclosure date with you. We fix first, then publish an advisory and credit
you in it unless you prefer otherwise.

If the report contains a real credential, redact it. We never need the value.

What vefkit protects against, and what it does not, is in the
[threat model](docs/threat-model.md).

## In scope

- A way to make `vefkit archive` write outside the archive repo, or modify or
  delete anything in a source folder
- A way to make it run commands it was not asked to run (for example through
  file names or config values)
- A file that the documented built-in excludes should stop, but that is copied
- A way to follow a symlink so that a file outside the source folder is read or
  copied, or a file is written outside the archive repo
- A config file that runs code without being asked, for example one that was
  only discovered and not named by the user

## Not a vulnerability

- A secret format the scanner does not know yet. That is a welcome
  [feature request](https://github.com/VefkHQ/vefkit/issues/new/choose); the
  README states that the scan is pattern-based and not a guarantee.
- A JavaScript config file running code after the user passed it with
  `--config`: such files are code by design. vefkit only discovers
  `vefkit.config.json` on its own; a `.mjs` or `.js` config that is merely
  present in the folder is not loaded.

## Supported versions

| Version | Receives security fixes |
| --- | --- |
| Latest release | Yes |
| Older releases | No. Please upgrade to the latest release. |

## Verifying a release

Starting with the first version published through the release workflow
(see [docs/releasing.md](docs/releasing.md)), npm releases are built on GitHub
Actions and carry a provenance statement: a signed record of the repository,
commit and workflow run that produced the package. No npm token is involved.

To check the packages installed in a project:

```bash
npm audit signatures
```

The package page on npmjs.com shows the same information under "Provenance".
Version 0.1.0 was published by hand and has no provenance statement.
