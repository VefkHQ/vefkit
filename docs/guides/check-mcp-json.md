# Check a project's .mcp.json for mistakes

A mistake in `.mcp.json` is easy to miss: a server does not start, or a token
ends up in git. Save this example as `.mcp.json` in an empty folder. The names
and the token are made up.

```json
{
  "mcpServers": {
    "tickets": {
      "type": "http",
      "url": "http://tickets.example.com/mcp",
      "headers": { "Authorization": "Bearer ghp_AAAAAAAAAAAABBBBBBBBBBBBCCCCCCCCCCCC" }
    },
    "calendar": { "type": "sse", "url": "https://calendar.example.com/sse" },
    "docs": { "command": "npx", "args": ["-y", "example-docs-mcp"] },
    "docs": { "command": "npx", "args": ["-y", "example-docs-mcp@1.4.2"] },
    "search": { "command": "./tools/search-server" },
    "notes": { "url": "https://notes.example.com/mcp" }
  }
}
```

```bash
npx @vefkhq/vefkit lint
```

```text
.mcp.json
  5:14   warning  server "tickets": http:// sends requests and headers unencrypted to tickets.example.com; use https://  mcp/insecure-url
  6:37   error    GitHub token [github-token] ghp_******** (40 chars) in headers.Authorization; write "${SERVICE_TOKEN}" and set it in your environment, then rotate the key  mcp/hard-coded-secret
  8:27   warning  server "calendar" uses the deprecated SSE transport; if the server offers it, use "type": "http"  mcp/deprecated-transport
  9:41   warning  server "docs": npx runs "example-docs-mcp" without an exact version; pin it (example-docs-mcp@<version>) so a new release is not run unread  mcp/unpinned-package
  10:5   warning  server "docs" is also defined on line 9 with other settings; only this one is used  mcp/duplicate-server
  11:28  warning  server "search": command "./tools/search-server" was not found  mcp/command-not-found
  12:16  error    server "notes" has a "url" but no "type"; add "type": "http"  mcp/schema
✗ Lint: 2 errors, 5 warnings in 1 of 1 file.
```

Each line gives the line and column, the severity, the problem and the rule.
`npx @vefkhq/vefkit lint --explain mcp/schema` prints why a rule exists.

## What each finding means

### `mcp/invalid-json` (error)

The file is not valid JSON, so no server in it loads. The other `mcp/` rules
need a file that parses, except `mcp/hard-coded-secret`, so the example above
cannot show this one. A comma after the last server is enough:

```text
.mcp.json
  4:3  error    invalid JSON: trailing comma before }  mcp/invalid-json
✗ Lint: 1 error, 0 warnings in 1 of 1 file.
```

Fix: go to that line and column and correct the syntax.
Source: [Claude Code MCP docs](https://code.claude.com/docs/en/mcp).

### `mcp/schema` (error)

An entry has no `command` and no `url`, a field has the wrong type, or `timeout`
is under 1000 milliseconds. In the example, `notes` has a `url` but no `type`.
Claude Code reads an entry without a `type` as a local command and skips it.
Fix: add `"type": "http"`. Source: [Claude Code MCP docs](https://code.claude.com/docs/en/mcp).

### `mcp/hard-coded-secret` (error)

A value looks like a real credential. `.mcp.json` is meant to be committed, so
everyone with access to the repository can read it. Fix: write
`"Bearer ${TICKETS_TOKEN}"`, set that variable in your environment, and rotate
the old token. The report masks the value.
Source: [Claude Code MCP docs](https://code.claude.com/docs/en/mcp).

### `mcp/command-not-found` (warning)

The `command` is not on your `PATH`, or the relative path does not exist, so the
server cannot start. Fix: install the program or correct the path. `npx`, `uvx`
and `docker` are not checked. Source: [Claude Code MCP docs](https://code.claude.com/docs/en/mcp).

### `mcp/insecure-url` (warning)

A `url` uses `http://` or `ws://` for a host that is not your own machine.
Requests and tokens then cross the network unencrypted. Fix: use `https://` or
`wss://`. Source:
[MCP authorization specification](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization).

### `mcp/deprecated-transport` (warning)

A server uses `"type": "sse"`, which is deprecated. Fix: if the server offers
HTTP, use `"type": "http"` and the address its documentation gives.
Source: [Claude Code MCP docs](https://code.claude.com/docs/en/mcp).

### `mcp/duplicate-server` (warning)

Two servers have the same name. Only the last one is used, and the first one
disappears without a message. Fix: rename or remove one. When both entries are
identical, `lint --fix` removes the copy.
Source: [RFC 8259, section 4](https://www.rfc-editor.org/rfc/rfc8259#section-4).

### `mcp/unpinned-package` (warning)

`npx`, `pnpx`, `bunx` or `uvx` starts a package without an exact version, so a
new release can run before anyone has read it. Versions after 0.2.1 also check
`pnpm dlx`, `yarn dlx`, `bun x`, `uv tool run` and `pipx run`. Fix: add the
version, such as `example-docs-mcp@1.4.2`, or `example-docs-mcp==1.4.2` for
`uvx`, `uv tool run` and `pipx run`. Source:
[MCP local server security](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/local-server-security).

## Switch a rule off or change its severity

Put a `vefkit.config.json` in the folder you run lint in:

```json
{
  "lint": {
    "rules": {
      "mcp/command-not-found": "off",
      "mcp/unpinned-package": "error"
    }
  }
}
```

A value is `"off"`, `"warning"` or `"error"`.

## Run it in CI

```yaml
name: lint
on: [push, pull_request]

permissions:
  contents: read

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: VefkHQ/vefkit@v0.2.1
        with:
          command: lint
```

The step fails on an error. To fail on warnings too, add
`args: --max-warnings=0`. A program that exists on your laptop can be missing in
CI, so you may want `mcp/command-not-found` off there, as in the config above.

Lint also checks `CLAUDE.md`, `AGENTS.md`, skills and `.claude` files:
[guide](lint-claude-md-and-agents-md.md).

## What it does not do

Lint only reads files. It never starts a server and never calls a URL, so it
cannot tell you whether a server works or whether a token is still valid.
