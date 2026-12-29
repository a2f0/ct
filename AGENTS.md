# Repository guidance

Read `README.md`, package READMEs, `scripts/README.md`, `docs/operations.md`,
`docs/api.md`, `docs/privacy.md`, `docs/dependency-upgrades.md`; update the
owning guide, don't duplicate. Group scripts under `scripts/` with root
`package.json` entrypoints; render `assets/brand` via `agent-tool.json`.

## Environment

Prepend `.mise.toml` Bun/Node/Ruby bins to `PATH` after `cd`; never run
`mise trust`. Install: `bun install --frozen-lockfile`, `bundle install` in
`packages/app-capacitor`, `bun run hooks:install`. Resolve repo via
`gh repo view --json nameWithOwner`. Use `<type>/<topic>` branches
(`agent-tool branch create`), sign Conventional Commits, keep unrelated edits,
never force-push or add attribution footers.

Never edit managed `.agents/skills`, `.claude/skills`, `.claude/settings.json`,
or `.codex/rules/agent-tool.rules`; after changing `@a2f0/agent-tool` or
`agent-tool.json` skills/permissions, run `bun run agents:sync` and commit
lockfile, skills, rules, and `.agent-tool-{skills,permissions}.json`.

## Validation & shipping

Validate: `bun run verify` (`check`, `test`, `build`, `package:smoke`) and
`bun run test:browser`; test behavior changes. `CI / verify` gates merges;
pre-push is static-only (run targeted tests first; read CI via
`agent-tool pr logs --head <commit>`).

Ship via `ship-pr` (`agent-tool versions prepare` for `packages/client` when
needed). Merges never deploy Workers or publish apps (a client bump may trigger
npm publish): deploy Workers only when requested via `bun run deploy`
(`deploy:preview` changes no remote state); upload store builds only when
requested via `packages/app-capacitor/README.md` lanes, and audit candidates
with `app-store-readiness` + `docs/readiness.md` before store submission
(record findings in the PR).

## Output capture

Run Bun tests via `bun run agent-tool bun test --log [-- args...]` and noisy
finite commands via `bun run agent:run --label <name> -- <cmd>`; inspect
`bun run agent:logs <log>` before accepting exit 0, and never narrow suites or
silence warnings. Run `check`, `verify`, reviews, previews, and interactive
tools directly.

## Disk space

Never stop/wait/ask on low disk/`ENOSPC`: run
`bun run agent-tool space --ensure 20 --apply` before heavy builds/tests or on
`No space left on device` (fallback: `space-cleanup`).

## Auth, privacy & secrets

- **Better Auth**: Admin UI and all data APIs require a provisioned Better Auth
  session; read-only except confirmed forget-IP deletion (`docs/api.md`).
  Registration is disabled in auth config and Worker route allowlist;
  create/reset accounts only via operator CLI (bound D1 statements, hidden
  prompts/stdin, never password args). Keep auth tables separate from clicks
  (admin sessions aren't visitor IDs); never expose data or site metadata
  before authorization.
- **Click data limits**: Never add raw text, form values, URLs, user/visitor
  IDs, visitor profiles, session IDs, hashed IPs, or fingerprints—only
  server-recorded request IP + coarse Cloudflare location (`docs/privacy.md`).
  Client stays inert until `init`, honors opt-outs before capture/flush,
  refuses automated browsers; per-tracker `overrideGpc` bypasses only GPC when
  explicitly `true` (default `false`).
- **Secrets**: `.secrets` links to `matrix-secrets/ct` (gitignored); never
  read, print, log, or commit secret values or copy other projects' keys.
  Wrangler OAuth suffices locally.

## State machines

Keep stateful flows explicit (`explicit-state-machines`): in
`packages/admin/src`, tag states `status`, colocate reducer/test
(`pager.ts`/`pager.test.ts`), and use `type` events, tagging async events with
a request id so only the current request can finish. Client tracker scheduler
fields are orthogonal SDK concerns, not phases.
