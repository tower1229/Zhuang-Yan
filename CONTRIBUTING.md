# Contributing to Zhuang-Yan (`persona-plugin`)

## Prerequisites

- Use a Node.js version compatible with both the plugin (`>=24.0.0`) and the locked OpenClaw host (`>=24.16.0 <25 || >=26.1.0` for `2026.12.21`).
- OpenClaw `>=2026.12.21` (installed in `node_modules` for typecheck and isolated integration tests)

## Architecture & Coding Rules

1. **Zero runtime dependencies**: `package.json` `dependencies` must remain empty; rely on Node.js built-ins and `openclaw/plugin-sdk/core` (`peerDependencies`).
2. **TypeScript discipline**:
   - Never use `enum`; use string literal unions.
   - Never use `any` unless strictly justified and documented.
   - Never pass a `model` override to `api.runtime.llm.complete` (forbidden for third-party plugins in OpenClaw `>=2026.12.21`).
3. **Storage & concurrency**:
   - All `openKeyedStoreV2` mutations and workspace file projections must go through `PersonaLifecycleService` (`src/runtime/persona_lifecycle_service.ts`) so disk projections stay serialized with CAS revisions.
   - Keep `StoredPersonaRecordV2` compact (large draft snapshots live under separate `snapshot:` keys) and strip `undefined` properties before writing to `openKeyedStoreV2`.
4. **Windows native compatibility**: Avoid POSIX-only file permission checks, shell-specific chaining, or hardcoded `HOME` assumptions.

## Verification Before Submitting

```bash
npm run verify
npm run test:integration
```

Both commands must exit `0` with zero skipped or failing assertions. See [docs/persona-skill-design.md](./docs/persona-skill-design.md) for module responsibilities and `.codex/review_policy.md` for the review bar.
