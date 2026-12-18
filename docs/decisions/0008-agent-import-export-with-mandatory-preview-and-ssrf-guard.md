# ADR-008: Portable Agent Import/Export with Mandatory Review Preview and SSRF Guardrails

## Status

Accepted

## Date

2026-12-18

## Context

`WORKSHOP_SPEC.md` Sections 2.2, 5, and 9.6 require portable Agent Import & Export supporting:

- Local folders or portable bundles (C3 Code JSON exports or Hermes-style `SOUL.md` + `skills/<slug>/SKILL.md` directories).
- Single Markdown agent files (`.md` with optional YAML frontmatter).
- GitHub URLs (file blob URLs, directory tree URLs, raw URLs, or repository root URLs).
- Export from the agent profile's `...` menu.

Security boundary from `WORKSHOP_SPEC.md` Section 5:

- "Preview all imported agents (local folders, `.md` files, and GitHub URLs) for explicit user review before saving—never blindly trust or execute imported content."

## Decision

1. **Two-Step Preview-Then-Confirm RPC Flow (`WorkshopAgentsService`):**
   - `previewImport`: Accepts a discriminated source (`localPath`, `githubUrl`, or `inlineBundle` for browser-uploaded files/folders), parses and sanitizes all fields (`name`, `roleDescription`, `color`, `conversationStyle`, `soulMarkdown`, `userMarkdown`, `skills[]`, `actions`, `askBeforeActing`, `worktreePolicy`, `limits`, `warnings[]`, `sourceSummary`), and returns a `WorkshopAgentImportPreview` **without writing to SQLite or the filesystem**.
   - `confirmImport`: Accepts the user-reviewed preview payload along with the explicitly chosen `scope` (`user` vs `project`), optional `projectId`, and optional C3 Code `providerInstanceId` + `model` (validated strictly against `ProviderRegistry` with zero silent fallback), then persists the agent and its `SOUL.md` / `USER.md` / `SKILL.md` files atomically.
2. **Strict GitHub Fetch & Local Path Hardening (`apps/server/src/workshop/agentImportExport.ts`):**
   - **GitHub URL allowlist:** Allow HTTPS URLs strictly on `github.com`, `raw.githubusercontent.com`, and `api.github.com`. Reject `http:`, IP literals, localhost, credentials in URLs, and arbitrary hosts to prevent SSRF.
   - **Bounded downloads:** Cap individual fetched files at 64 KiB, total skills per import at 25, and HTTP request timeout at 15 seconds. Reject symlinks escaping local import roots and validate every skill slug via `slugifyAgentName` / `isSafeIdentifier`.
   - **Never execute imported content:** Parse files strictly as UTF-8 text/JSON/YAML frontmatter—never evaluate scripts or auto-enable dangerous actions without showing them in the preview.
3. **Portable Export (`exportAgent`):**
   - Export returns a versioned `WorkshopAgentExportBundle` (`formatVersion: 1`) containing profile metadata, `SOUL.md`, `USER.md`, and all `SKILL.md` bodies (explicitly excluding project-scoped `MEMORY.md` and provider secrets/credentials so exported bundles stay safe to share).
   - Web UI offers both **Export bundle (.json)** and **Export Markdown (.md)** from the agent's `...` menu.

## Alternatives Considered

### Single-Step "Import Now" Endpoint

- Pros: One fewer RPC action.
- Cons: Violates `WORKSHOP_SPEC.md` Section 5 ("Preview all imported agents... for explicit user review before saving") and lets remote GitHub content silently create agents or request shell actions before review.
- Rejected: Explicit two-step `previewImport` → `confirmImport` enforces review at the protocol level.

### Client-Side GitHub Fetching from the Browser

- Pros: No server HTTP code.
- Cons: Fails on CORS for `github.com` HTML/blob URLs, cannot inspect local filesystem folders via server paths, and duplicates parsing logic between local and remote sources.
- Rejected: Centralized server parser in `agentImportExport.ts` handles local paths, browser-uploaded files/folders, and GitHub URLs with uniform validation and security caps.

## Consequences

- Both C3 Code JSON exports and Hermes-style `SOUL.md` + `SKILL.md` folders import seamlessly with a clear review UI.
- Exported bundles never leak provider credentials or project-private `MEMORY.md`.
- Untrusted GitHub URLs cannot reach internal/loopback services or exhaust server memory.
