# Contributing to Zhuang-Yan (`persona-plugin`)

## Prerequisites

- Use a Node.js version compatible with both the plugin (`>=24.0.0`) and the locked OpenClaw host (`>=24.16.0 <25 || >=26.1.0` for `2026.12.21`).
- OpenClaw `>=2026.12.21` (installed in `node_modules` for typecheck and isolated integration tests)

## Documentation and interoperability

Start with the [documentation map](docs/README.md), [v1 specification](docs/protocols/interaction-preferences/v1/README.md) and [acceptance records](reports/interaction-preferences-v1/README.md). Keep the two README routes, the bundled Skill, the interview prompts and the tests consistent.

The protocol directory is self-contained. For a compatible change, update the specification, schema, fixtures and examples together. From that directory, run `node examples/verify.mjs --print-checksums` and review the output before updating `SHA256SUMS.txt` (UTF-8, LF). Run `node examples/verify.mjs` and update the reviewed manifest digest in the documentation test. Distribute the same complete snapshot to consumers, including Her. Each project must pass its own checks with no sibling checkout. Use a new major version for incompatible changes.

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
npm ci --ignore-scripts
npm ls --all
npm run verify
npm run test:integration
node docs/protocols/interaction-preferences/v1/examples/verify.mjs
```

All checks must exit `0` with zero skipped or failing assertions. See [docs/persona-skill-design.md](./docs/persona-skill-design.md) for module responsibilities and `.codex/review_policy.md` for the review bar.

## Preparing a release

1. Review the [unreleased changes](CHANGELOG.md), the package and manifest versions, and the [upgrade path](docs/release-and-install.md#保留现有人格升级). Exercise the installed archive with synthetic data. Retain the previous archive separately for rollback.
2. Record both `npm audit --omit=dev` and `npm audit`. The development host pins npm, which bundles its own dependencies including `tar` and `promzard`. Keep installation scripts disabled and use only trusted archives. Recheck the scoped overrides on each host update. The package contract test exercises the actual host resolution paths.
3. After verification, use `npm pack --offline --ignore-scripts` and inspect the file list and SHA-256. Run `npm publish ./persona-skill-2.0.0.tgz --dry-run --ignore-scripts` on the exact archive. Update the example filename for later versions. Record the source commit and artifact digest together.
4. For ClawHub, validate the plugin with `clawhub package validate --out <outside-repository> .`. The standalone `persona-skill` listing uses the Skill format. Check the publisher, name and package family before planning a separate `code-plugin` release. A local dry run cannot verify ownership or reserve a registry name.
