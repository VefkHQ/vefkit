# Check CLAUDE.md, AGENTS.md, skills and .mcp.json for mistakes

> `npx github:VefkHQ/vefkit` builds and runs the `main` branch. The npm release
> 0.1.0 does not have `lint` yet.

```bash
npx github:VefkHQ/vefkit lint            # the current folder
npx github:VefkHQ/vefkit lint --fix      # also apply the safe fixes
```

No config, no account, no model call. Example:

```text
.mcp.json
  1:72  error    Anthropic API key [anthropic-key] sk-a******** (108 chars) in env.API_KEY; write "${API_KEY}" and set it in your environment, then rotate the key  mcp/hard-coded-secret
AGENTS.md
  3:5   error    @missing.md does not exist (imports resolve from this file's folder)  memory/broken-reference
skills/x/SKILL.md
  1:1   error    frontmatter has no "description"  skill/frontmatter
```

| File | What it finds |
| --- | --- |
| `CLAUDE.md`, `AGENTS.md` | imports and links to missing files, `npm run` scripts that do not exist, files that are too long, credentials |
| `SKILL.md` | missing or unreadable frontmatter, a name that differs from its folder, broken links, a description that never says when to use the skill |
| `.mcp.json` | invalid JSON, wrong server fields, hard-coded keys, plain `http://` servers |
| all of them | invisible Unicode characters, `curl … \| sh`, instructions hidden in HTML comments |

`npx github:VefkHQ/vefkit lint --explain <rule>` shows why a rule exists and the
document it is based on.

In CI, the exit code is `1` on an error; `--format json` and
[SARIF](../../README.md#sarif-output) are available.

It does not judge whether your instructions are good, and it does not read
Cursor or Copilot rule files. If you need those, or an editor plugin, look at
[agnix](https://github.com/agent-sh/agnix) or
[ctxlint](https://github.com/YawLabs/ctxlint).
