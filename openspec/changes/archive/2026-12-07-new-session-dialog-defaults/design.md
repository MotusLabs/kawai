# Design

## Context

Everything here is in `src/client/components/NewSessionModal.tsx`:

- The Session kind `<select>` renders `<option value="terminal">Terminal</option>` before `<option value="chat">AI agent</option>`. `defaultKind()` picks the preselected kind on its own (chat for generic opens, terminal for change-section opens), so the `<option>` order is purely visual.
- `handleCustomSelect()` sets `selectedPresetId` to `null` and `command` to `''`. Clicking `Custom` and arrowing onto it both call it.
- The open block sets `command` from: an `initialCommand` that matches a preset (that preset), an unmatched `initialCommand` (verbatim, Custom mode), the default preset, the first preset, or, with no presets, `''` in Custom mode.
- The command input is always shown under the preset chips and always reflects `command`. Submit sends `command.trim() || undefined`, and the server falls back to `claude` (`SessionManager.ts:547`).

## Goals / Non-Goals

**Goals:** the Custom default and the option order in the specs (see `specs/`).

**Non-Goals:**
- Changing the server's empty-command fallback (`claude`).
- Detecting the user's `$SHELL` or the remote host's shell. The user asked for the literal `/bin/bash`.
- Making the default configurable in settings.
- Remembering the last custom command between opens.

## Decisions

- **D1: One constant, `DEFAULT_CUSTOM_COMMAND = '/bin/bash'`, used by `handleCustomSelect()` and the no-preset open branch.** A single source keeps the two paths from drifting. The alternative, a `placeholder` of `/bin/bash`, was rejected: a placeholder submits nothing, so the server would still start `claude`.
- **D2: Re-picking Custom resets the input to `/bin/bash`.** Today re-picking Custom resets it to `''`, so a typed custom command is already lost that way. Keeping "selecting Custom sets a known value" is the smallest change. Preserving a typed value would need new state, which this change does not ask for.
- **D3: An unmatched `initialCommand` wins over the default (row C4).** It is an explicit command from the caller, and the open block already treats it as Custom mode with its own value.
- **D4: Swap the two `<option>` elements and nothing else.** `value` strings, `aria-label`, and `defaultKind()` stay as they are, so e2e `selectOption('chat' | 'terminal')` calls and the preselection rules keep working.

### Acceptance oracles

Command input value right after each event (Terminal kind; presets `DEFAULT_PRESETS` = Claude, Codex, Pi unless stated):

| id | event | presets | initialCommand | input value | checked chip |
|----|-------|---------|----------------|-------------|--------------|
| C1 | open, then click `Custom` | default | none | `/bin/bash` | Custom |
| C2 | open, then arrow onto `Custom` | default | none | `/bin/bash` | Custom |
| C3 | open | none (`[]`) | none | `/bin/bash` | Custom |
| C4 | open | default | `bun run dev` (no match) | `bun run dev` | Custom |
| C5 | open | default | `claude` (matches Claude) | `claude` | Claude |
| C6 | open, click `Custom`, click `Codex` | default | none | Codex's full command | Codex |
| C7 | open, click `Custom`, type `zsh`, click `Custom` again | default | none | `/bin/bash` | Custom |
| C8 | open, click `Custom`, submit untouched | default | none | onCreate command arg `/bin/bash` | — |

Session kind selector (option elements in DOM order):

| id | entry point | options | selected value |
|----|-------------|---------|----------------|
| K1 | generic open | `[chat "AI agent", terminal "Terminal"]` | `chat` |
| K2 | change-section open (`initialAutoStartChange` set) | `[chat "AI agent", terminal "Terminal"]` | `terminal` |

## Risks / Trade-offs

- [A remote host without `/bin/bash`] → the session fails to start there. The user can edit the input, and remote hosts are Linux/macOS boxes where `/bin/bash` is near-universal. Detecting a remote shell is out of scope.
- [Users who relied on "Custom + empty = claude"] → they now get bash. The `Claude` preset is the supported way to start claude, and clearing the input still falls back as before.

## Implementation contract

### Acceptance

- A1: Rows C1–C8 hold: after each listed event the command input and checked chip are exactly as tabulated, and C8's `onCreate` receives `/bin/bash` as its command argument.
- A2: Rows K1 and K2 hold: the Session kind selector's option elements are exactly `chat`/`AI agent` then `terminal`/`Terminal`, and the selected value follows the entry point.
- A3: No other dialog behaviour changes. The first-prompt default for `/bin/bash` is Nothing, remote-host creation works as before, and the server keeps its empty-command fallback.

### Invariants

- I1: Only `NewSessionModal.tsx` holds the literal `/bin/bash`, once, as `DEFAULT_CUSTOM_COMMAND`.
- I2: The `value` attributes `terminal` and `chat` and the `aria-label` `Session kind` are unchanged.

### Scope

- `src/client/components/NewSessionModal.tsx`
- `src/client/__tests__/newSessionModal.test.tsx`
- `src/client/__tests__/newSessionAgentLabel.test.tsx`
- `src/client/__tests__/newSession*.test.tsx`
- `tests/e2e/*.spec.ts`

### Verification

- V1: A table-driven test commits rows C1–C8 verbatim, each annotated with the matching `workspace-navigation › Custom terminal command starts from /bin/bash › …` scenario. Mutants: `handleCustomSelect` setting `''` fails C1, C2, C7, C8; the no-preset branch setting `''` fails C3; the default applied over an unmatched initial command fails C4.
- V2: UI1 in `newSessionAgentLabel.test.tsx` asserts K1's exact ordered list, and a new test asserts K2 under `Order is independent of the preselection`. Mutant: the original option order fails both.
- V3: `grep -rn "/bin/bash" src/client` names only the constant's line and tests (I1).
- V4: `bun run build`, `bun run check` on the clean committed tree, `bun run test:e2e` for the specs that open the dialog, and `openspec validate new-session-dialog-defaults --strict` pass.

### Excluded

- X1: No change under `src/server/` or `src/shared/`, and no settings or database changes.
- X2: No change to command presets, `defaultKind()`, or the first-prompt rules.
