# Task 60-11 — Claude Code plugin: prompt guard, local reveal, file guard

**Parent:** [60-pii-masking.md](60-pii-masking.md) · **Needs:** 60-10 (server masking,
`PrivacyToken`, Reveal API).
**Scope:** Claude Code only (CLI, IDE, and any Claude Desktop surface that runs Claude Code).
The Claude Desktop chat app does not run these hooks; there, 60-10 is the only guard.

## Why

60-10 masks what Sound Suite returns. Three gaps stay open on the client side:

1. What the user **types**: a real name in a prompt goes straight to the model.
2. The **answer** holds placeholders; the user needs the real text without sending it back.
3. Claude Code's own tools (`Read`, `Grep`, `Bash`) can read case PDFs and text from disk
   and send them raw, around Sound Suite entirely.

A plugin's hooks run on the user's machine, outside the model, so they can close these.

## Rule that every part follows

Anything that ends up in the conversation goes to the model provider. So the plugin never
puts real values **into** the conversation. Hooks may mask, block, or write to local files
and the browser; never restore into context.

## Hook facts (Claude Code hooks reference)

Read on 2026-12-12: the `UserPromptSubmit` and `PostToolUse` decision sections and
`PreToolUse` `updatedInput`. **Not yet read:** `PreToolUse` deny and the `Stop` input
(`transcript_path`); check them before building.

| Hook | Can do | Cannot do |
|---|---|---|
| `UserPromptSubmit` | block the prompt (`decision: "block"`, `reason` shown to the user); add context | rewrite the prompt text |
| `PreToolUse` | deny a call; change its input (`updatedInput`) | — |
| `PostToolUse` | replace what Claude sees as the result (`updatedToolOutput`) | — |
| `Stop` | run a script when Claude finishes; gets `transcript_path` | — |

To verify in the build: that a blocked prompt is kept out of the context sent to the model,
and the exact `PostToolUse` field name for MCP tools on the installed version
(`updatedToolOutput` vs `updatedMCPToolOutput`).

## Parts

### 1. Prompt guard (`UserPromptSubmit`)

- The hook sends the prompt to `POST /api/privacy/scan` on the user's own Sound Suite server
  (URL and API key from env: `SS_URL`, `SS_API_KEY`; never in plugin files).
- The server checks it with the same recognizers and the profile's known-entity list (60-03),
  and returns hits as placeholders it mints in `PrivacyToken`.
- On a hit, the hook blocks and shows: "Your prompt names 2 private values. Use
  `[PERSON k9x2]`, `[SSN q7d1]` instead." with a ready-to-copy masked prompt.
- Server unreachable → block with a clear message (fail closed), and an env switch
  `SS_PRIVACY_GUARD=warn` for offline work.
- Allow list from the profile (judges per D5, public places) is applied server-side.

### 2. Result check (`PostToolUse`, matcher `mcp__sound-suite.*`)

- If a Sound Suite result has `privacy.masked !== true` while the plugin is on, replace the
  result with an error: "Sound Suite returned unmasked data; masking is off on the server."
  A second guard if the server switch is off by mistake.

### 3. Other MCP servers (`PostToolUse`, opt-in per server)

- Optional: mask results from other MCP servers through `POST /api/privacy/mask`. Off by
  default (most return public data, for example a case-law search). Allow list of server
  names in the plugin config.

### 4. File guard (`PreToolUse` on `Read`, `Grep`, `Glob`, `Bash`)

- The hook fetches the case folder list (`Case.path` rows, cached 5 min) and denies `Read` /
  `Grep` on paths inside a case folder, and `Bash` commands that name one, with: "Case files
  are private. Use the Sound Suite MCP tools; they mask the text."
- `Bash` checks are best effort (a shell command can hide a path). Say so in the docs.

### 5. Local reveal (`Stop` hook)

- Reads the last assistant message from `transcript_path`, sends it to
  `POST /api/privacy/reveal`, writes the result to
  `~/.soundsuite/reveal/<session-id>.md` (mode 600), and prints only the file path to the
  terminal (never the text: stdout can reach the model in some hook events).
- Optional: open the dashboard Reveal page instead of writing a file.
- Files older than 7 days are removed by the hook.
- Later, after a spike: a side panel that shows the restored text.

## Layout

```
plugins/soundsuite-privacy/
  .claude-plugin/plugin.json
  hooks/hooks.json
  hooks/prompt-guard.mjs   result-check.mjs   file-guard.mjs   reveal.mjs
  README.md
```

Server side (added to 60-10's routes): `POST /api/privacy/scan`, `/mask`, `/reveal`, all
behind the existing API-key auth, all audit-logged without values.

## Tests (synthetic data only)

- Each hook script runs on recorded hook-input JSON and gives the expected output JSON:
  prompt with a sentinel name → block with the right placeholder; clean prompt → allow;
  server down → block; `Read` in a case folder → deny; unmasked Sound Suite result →
  replaced; Stop → file written with mode 600 and the real names, stdout holds the path only.
- End to end in a throwaway Claude Code session (manual, recorded in this file): sentinel
  name typed → blocked; masked prompt → tool call unmasked on the server; reveal file holds
  the real names.

## Acceptance

- No sentinel value appears in the session transcript sent to the model in the end-to-end
  run, except the ones the user typed after a `warn`.
- The plugin installs with `claude plugin install` from this repo and needs only
  `SS_URL` and `SS_API_KEY`.
