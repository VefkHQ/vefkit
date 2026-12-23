# Releasing vefkit

Releases are published by `.github/workflows/release.yml` through npm
**trusted publishing** (GitHub OIDC). No npm token exists in the repository or
the organisation, and npm attaches a provenance statement that links each
version to the workflow run and commit that built it.

Only the maintainer can release: `v*` tags are restricted by a tag ruleset, the
tagged commit has to be on `main`, and the publish job waits for approval of
the `npm` environment. That environment exists: it has the maintainer as
required reviewer and accepts deployments only from `v*.*.*` tags.

## One-time setup (maintainer)

On npmjs.com, in the settings of `@vefkhq/vefkit`, under "Trusted Publisher",
choose GitHub Actions and enter exactly (the fields are case-sensitive):

| Field | Value |
| --- | --- |
| Organization or user | `VefkHQ` |
| Repository | `vefkit` |
| Workflow filename | `release.yml` |
| Environment name | `npm` |
| Allowed actions | tick "Allow `npm publish`"; the workflow publishes directly |

A new trusted publisher expires unless it publishes within two days, so add it
shortly before the first release that uses it.

The GitHub side is done: the `npm` environment is already set up.

After the first successful release, in the package's "Publishing access"
settings choose "Require two-factor authentication and disallow tokens", and
revoke any old automation token.

## Each release

1. Prepare the release commit on a branch: set the version in `package.json`,
   `package-lock.json`, `.claude-plugin/plugin.json` and `action.yml` (the
   default of `version`; a test compares it), move the "Unreleased"
   entries in `CHANGELOG.md` under the new version and date, and update the
   version in the README (`rev:` in the pre-commit example and the `uses:` lines
   of the action).
2. Try the workflow without publishing: Actions, "Release", "Run workflow", and
   choose that branch. This runs the build, the tests and
   `npm publish --dry-run`, which fails for a version that npm already has. Then
   put the commit on `main`.
3. Tag that commit and push the tag: `git tag v1.2.3 && git push origin v1.2.3`.
   The workflow fails early if the tag is not `v` plus the `package.json` version.
4. Approve the `npm` environment when the run asks for it. Dependencies are
   installed with `--ignore-scripts` in the publish job, so no install script
   runs where the publishing identity is available.
5. Check the result (below), then write the GitHub release notes.

A pre-release version such as `1.2.3-rc.0` is published under the `next`
dist-tag, so `npm install @vefkhq/vefkit` keeps installing the last stable
version. Use one to try a change to the release workflow itself.

## Checking a published version

```bash
npm view @vefkhq/vefkit@1.2.3 dist.attestations   # must not be empty
npm audit signatures                              # in a project that installed it
```

The package page on npmjs.com shows a provenance badge with the commit and the
workflow run.

## If the publish job fails

- **"is not on main":** the tag points at a commit that is not in `main`.
  Delete the tag, tag the release commit on `main` and push again.
- **Authentication error:** one of the four fields on npmjs.com does not match
  (workflow file name, environment name, letter case). A trusted publisher
  cannot be edited: delete it and add it again.
- **"npm is too old":** trusted publishing needs npm 11.5.1 or newer and Node
  22.14 or newer; raise `node-version` in the workflow.
- A version number can never be reused on npm. Fix the problem, bump the patch
  version and tag again.
