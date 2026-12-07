# Proposal

## Why

When a user creates a Terminal session in the New Session dialog and picks the `Custom` command preset, the command input starts empty. The server treats an empty command as `claude` (`SessionManager.ts`, `command?.trim() || 'claude'`), so a user who wants a plain shell has to know to type one, and an untouched Custom choice starts an agent instead. Also, the Session kind selector lists `Terminal` before `AI agent`, though `AI agent` is preselected on every generic open, so the default option is not the first one listed.

## What Changes

- Choosing the `Custom` command preset, by click or with the arrow keys, fills the command input with `/bin/bash`. The user can still edit or clear it.
- A Terminal open with no command presets (so the dialog starts in Custom mode) also fills the input with `/bin/bash`.
- An `initialCommand` that matches no preset keeps its own value. A preset selection still fills the input with that preset's command.
- The Session kind selector lists `AI agent` first and `Terminal` second. Which kind each entry point preselects stays the same.
- Not changed: the server's fallback for an empty command (`claude`), the first-prompt ("Start with") rules (`/bin/bash` matches no preset and has no `claude`/`codex` token, so it defaults to Nothing), presets, and remote-host creation.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `claude-session-profiles`: the requirement "The New Session dialog names agent sessions independently of runtime" now also fixes the option order: `AI agent` first, `Terminal` second.
- `workspace-navigation`: adds a requirement that Custom command mode starts from `/bin/bash`.

## Impact

- `src/client/components/NewSessionModal.tsx`: the order of the Session kind `<option>` elements, the `Custom` select handler, and the no-preset branch of the open block.
- `src/client/__tests__/newSessionModal.test.tsx` and its siblings: tests that expect an empty input after Custom (for example "the command picker arrows through the presets and Custom, wrapping") or that read the option order.
- No server, API, settings, or database changes.
