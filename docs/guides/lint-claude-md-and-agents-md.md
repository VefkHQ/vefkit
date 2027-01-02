# Check CLAUDE.md, AGENTS.md, skills and .mcp.json for mistakes

```bash
npx @vefkhq/vefkit lint            # the current folder
npx @vefkhq/vefkit lint --fix      # also apply the safe fixes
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
| `GEMINI.md` | the same, without the length |
| `.github/copilot-instructions.md`, `.github/instructions/**/*.instructions.md` | `npm run` scripts that do not exist, credentials |
| `SKILL.md` | missing or unreadable frontmatter, a name that differs from its folder, broken links, a description that never says when to use the skill |
| `.claude/agents/*.md` | a missing name or description, a misspelled field, a wrong `tools` or `permissionMode` value |
| `.mcp.json` | invalid JSON, wrong server fields, hard-coded keys, plain `http://` servers |
| `.cursor/mcp.json` | the same, as far as Cursor documents it |
| `.claude/settings.json` | invalid JSON, a field of the wrong type, permission rules without effect, hooks with a misspelled event, a wrong or missing field, or a script that does not exist |
| `hooks/hooks.json` of a plugin | the same checks of hooks |
| all of them | invisible Unicode characters, `curl … \| sh`, instructions hidden in HTML comments |

`npx @vefkhq/vefkit lint --explain <rule>` shows why a rule exists and the
document it is based on.

All rules are in the [README](../../README.md#lint-agent-files); [lint.md](../lint.md)
says how to switch one off. In CI, the exit code is `1` on an error; `--format json` and
[SARIF](../output-formats.md#sarif-output) are available.

It does not judge whether your instructions are good, and it does not read
Cursor rule files (`.cursor/rules`). If you need those, or an editor plugin, look at
[agnix](https://github.com/agent-sh/agnix) or
[ctxlint](https://github.com/YawLabs/ctxlint).
