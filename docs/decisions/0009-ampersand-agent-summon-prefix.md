# ADR-009: Change Agent Summon Prefix from `~` to `&`

## Status

Accepted (supersedes the `~` prefix choice in [ADR-007](0007-tilde-agent-summon-syntax-and-turn-injection.md))

## Date

2026-12-18

## Context

[ADR-007](0007-tilde-agent-summon-syntax-and-turn-injection.md) initially chose `~agent` as the Workshop agent summon prefix. However, `~` conflicts ergonomically with Markdown strikethrough (`~~text~~`), Unix home paths (`~/...`), and numeric approximations (`~10ms`). We need a clean single-character prefix that does not interfere with any existing C3 Code composer trigger (`@` files/threads/models, `/` slash commands, `$` provider skills, `#` pull requests) or Markdown syntax.

## Decision

Change the Workshop agent summon prefix everywhere (Group Chat, normal C3 Code chat threads, agent cards, scheduled-task routine matching, and `WORKSHOP_SPEC.md`) from `~` to `&` (e.g., `&foreman`, `&backend-builder`):

1. **Trigger Detection (`detectComposerAgentTrigger`):** Match `&([a-zA-Z0-9_-]*)$` at token start or after full-width punctuation, rejecting `&&` (shell chaining), mid-token `&` (URL query strings like `a=1&b=2`), and pure numeric tokens (`&10`).
2. **Message Parsing (`parseAgentSummons`):** Match `&[a-z][a-z0-9_-]{0,63}` outside fenced code blocks and inline code spans, with a trailing boundary that explicitly excludes `;` and `=` so HTML entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`) and query parameters (`&foo=bar`) are never misinterpreted as agent summons, and standalone prose `&` (`A & B`) never matches because a letter must immediately follow `&`.

## Alternatives Considered

### `!agent`

- Pros: Familiar chat-bot command prefix.
- Cons: Collides visually with JS/TS boolean negation (`!isValid`) and Markdown image syntax (`![alt](url)`).
- Rejected: User selected `&agent` for cleaner prose and Markdown ergonomics.

### `^agent` or `%agent`

- Pros: Low collision rate in English prose.
- Cons: Less natural as an "include/loop in this agent" glyph compared to `&`.
- Rejected: `&agent` reads naturally in both Group Chat and everyday prompts.

## Consequences

- Zero collision with `@`, `/`, `$`, `#`, Markdown formatting, shell `&&`, HTML entities, or URL query parameters.
- All existing turn-injection, project-isolation, and Labs-flag gating invariants from ADR-007 remain unchanged.
