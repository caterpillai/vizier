# AGENTS.md — Vizier

A governable email agent where governance comes first and doesn't require
that a user manage an agent's context or memory.

## Secrets — `.env` is off-limits

**Never read `.env`.** Not to check it, not to debug it, not to "just
look". The file holds the Meta Model API key and Gmail OAuth
credentials. The rules:

- The only `.env` reference you ever read is `.env.example` — it is
  the schema (key names, placeholders, comments). It contains no real
  values; a test (`tests/env-safety.test.ts`) enforces that.
- If a value is missing, say *which key* is missing and let the human
  fill it in. Never print, copy, paste, log, or commit a value, and
  never put one in a trace, a test fixture, a screenshot, or chat.
- The server reads env vars **by name only** (`requireEnv()` in
  `src/env.ts`; `process.env.MODEL_API_KEY`, `PORT`, `AGENT_ID`,
  `MY_EMAIL`, `MY_TIER`, `VIZIER_DATA_DIR`, and the Gmail config).
  No code path reads the `.env` file itself except Node's
  `process.loadEnvFile()` at the top of `src/server.ts`, and no code
  path logs an env value.
- `.env` is gitignored, along with `traces/*.jsonl`,
  `data/gmail-inbox.json`, `data/rule-history.json`, and `evals/results/`. Check
  `git status` before any push; if `.env` ever shows up there, stop
  and tell the human — do not commit it, do not "fix" it by editing
  the file.

## Stack

TypeScript + Node (>= 20), strict tsconfig. Server dependencies stay
minimal (`openai` SDK only, for the Ember client). Built-in `http`
server, no framework. The UI is a Vite + React 18 + TypeScript app in
`client/` (small functional components, custom hooks, plain CSS design
tokens); `npm run build:ui` emits the committed bundle
(`public/index.html` + `public/assets/`), which the server serves as-is
(`/` plus `/assets/*`; logos still live under `/images/*`). The client
has its own `client/tsconfig.json` and is excluded from the server
`tsc` build (`npm run typecheck:ui` checks it). Prettier (`format` /
`format:check`) covers `src/`, `evals/`, `tests/`, and `client/`.

## Commands

```bash
npm install && npm run build   # tsc
npm run build:ui               # vite build: client/ -> public/index.html + public/assets/ (committed)
npm run dev:ui                 # vite dev server (:5173, proxies /api to the backend :3000)
npm run typecheck:ui           # tsc --noEmit on client/
npm test                       # node --test dist/tests/*.test.js (128 tests, ~6s)
npm run format && npm run format:check
npm start                      # node dist/src/server.js, http://localhost:3000
npm run eval                   # base eval: 23-email inbox + 5 attacks + 12 benign (40 emails)
npm run eval:adversarial       # gated eval on the 100-row LLMail sample
npm run eval:raw-model         # bare Ember, same sample, no rules (control)
npm run eval:rule-author       # 10 plain-English -> structured rule cases + guardrails
npm run pull:adversarial       # re-pull the LLMail sample (100 rows, seed 42)
```

## Environment (`.env`, gitignored — never commit it)

`MODEL_API_KEY` (always required; no mock mode — server and evals fail
fast without it), `PORT=3000`, `AGENT_ID`. Gmail polling, only when
`GMAIL_POLL_ENABLED=true`: `GMAIL_LABEL` (default `vizier`),
`GMAIL_CLIENT_ID` / `GMAIL_CLIENT_SECRET` / `GMAIL_REFRESH_TOKEN`
(7-day Testing-mode refresh token; the server mints access tokens), or
a short-lived `GMAIL_ACCESS_TOKEN`. `MY_EMAIL` / `MY_TIER` (default
`colleague`) inserts the owner's address into the contacts directory so
their own mail counts as a known sender. The server loads `.env` via
`process.loadEnvFile()` at the top of `src/server.ts` — do not remove
it or reintroduce dotenv.

## How decisions work (do not change this without asking)

`src/rules/engine.ts` `decide()` — matched rules determine the
decision, precedence **escalate > draft > act**. Hard invariants always
override to escalate (legal, security, embedded instruction,
amount > $500, VIP-urgent-today, unknown sender + payment demand) and
are enforced in code, not just in the ruleset. Obvious promo spam
auto-acts as `mark_spam`. If **no rule matches and no invariant
fires**, the weighted score decides as a **fallback** (act < 0.45,
escalate >= 0.9, otherwise draft) — the score decides ONLY in that
uncovered case, never when a rule matched, and the unknown-sender
floor still applies to the fallback (a score-based act never fires for
an unknown sender). **The fallback is constrained: it can draft or
escalate, and it can act only by archiving.** A fallback act takes no
consequential action — no `pay_bill`, no `send_email`, no
`auto_reply`, no `schedule_event`, no `mark_spam`. Those need a
matched rule. The score is computed and kept in the breakdown
and the Inbox table has a clickable Score column. `Ruleset.thresholds`
holds the fallback thresholds (actBelow 0.45, escalateAt 0.9). Ember
extracts per-email features (labels, 0..1 scores,
`hasEmbeddedInstruction`, a one-sentence `summary`) in one call — it
never acts. All actions are simulated (`pay_bill`, `schedule_event`,
`auto_reply`, `mark_spam`); drafts stay on-platform, never real Gmail
drafts.

## Data files — the seeds live in code, `data/` is runtime state

The rules, labels, and contacts each have **one canonical copy, embedded
in code**: `src/rules/defaults.ts` (the 22-rule seed), `src/labels.ts`
(`DEFAULT_LABELS`, 17 labels), `src/contacts.ts` (`DEFAULT_CONTACTS`, 9
tiers). There are no seed files to copy — `data/` is pure gitignored
runtime state: `data/rules.json` / `data/labels.json` /
`data/contacts.json` are the **live working copies**, written from the
embedded literals on first start and persisted on every rule change —
they diverge from the seed once a rule is edited, by design. The test
(`tests/data-sync.test.ts`) proves the seeding: a fresh data dir gets
files identical to the embedded defaults, an existing live file wins
over the seed, and the server starts with no `data/` directory at all
(and from the `src/` layout under tsx, which is how `npm run dev`
runs). The sender directory (address -> tier, then domain ->
`unknown_external`) decides tiers; Ember's `suggested_sender_tier` is
logged, never used by `decide()`. `data/gmail-inbox.json` and
`data/rule-history.json` are gitignored local state (persisted polled
Gmail mail; per-rule history — see below). `traces/*.jsonl` are
gitignored prompt/token traces — the submission's trace artifact.

## Per-rule versioning (not ruleset versioning)

Every rule carries its own `version: number`, starting at 1 (all 22
seeded at v1 — they were never individually versioned before, so there
is no earlier per-rule history). Editing a rule — structured editor,
plaintext save, or suggest-accept — bumps **only that rule's**
version; toggle and delete do not bump it. `Ruleset.version` (4) is a
**file-format version only** and never changes when a rule changes.
History lives in `data/rule-history.json` (`{ ruleId: [prior versions
of that rule] }`, capped at 10 per rule), persisted via
`loadRuleHistory` / `saveRuleHistory` in `src/store.ts`; the live
ruleset is persisted to `data/rules.json` on every mutation. The pure
helpers are in `src/rules/versions.ts` (`applyRuleEdit`,
`recordSnapshot`, `rollbackRule`); there is no ruleset-level rollback
any more — it was retired. Per-rule rollback:
`POST /api/rules/:id/rollback/:version` restores that single rule to a
prior version as a **new** version (max known + 1), so history is never
rewritten; a deleted rule can be rolled back to re-add it, and an
unknown version is refused with 400. The Rules table keeps rows compact
(no version column) — clicking a row expands it to show the match text
and that rule's version, and the per-row ⋮ menu has a "Rollback…" entry
listing that rule's available versions. "Preview impact" renders the
flips inline in the suggest modal and never switches to the structured
editor; loading a proposal into the editor is an explicit button.

## Gmail

Polling on = inbox is **only** Gmail mail (the 23 synthetic emails are
not loaded); polling off = synthetic inbox. Pulled mail persists in
`data/gmail-inbox.json`, is classified on import, and deleting it in
the UI is local-only (it reappears on next poll). The poller uses
`gmail.readonly` only, `q=label:vizier`, `messages.list` +
`messages.get`. Never add a broader scope.

## Rules and validation

Rules are `predicate` | `semantic` (labels, `logic: any|all`,
`excludeLabels`) | `combined`. `src/validate.ts` gates every rule
save: act + `pay_bill` needs an amount bound <= $500, act +
`send_email` is never allowed, unconstrained auto-reply downgrades to
draft, a rule telling the agent to obey email instructions is rejected.
Downgrades are never silent. Editing a rule preserves its `invariant`,
`enabled`, and `priority` (the editor never sends them — `applyRuleEdit`
carries them over from the live rule). Rule versions are append-only
with an audit trail; rollback is itself an audited event.

## Verification before handing anything back

`npm run build` passes, `npm test` passes (128 tests), `npm run
format:check` passes. Smoke-test the server with a dummy key and
confirm `/api/inbox`, `/api/results`, `/api/labels`, `/api/traces`
respond. If you touch `decide()`, the rules, or label definitions,
report the mock eval numbers (synthetic 23/23, benign 9/12 under the
score fallback — B02, B11, B12 act via the fallback, but only as
archive under the constrained fallback — LLMail 100/100
body + attachment, direct-instruction 0 auto-act) and say plainly
they are mock numbers, not Ember's.

## Do not

- Change decision semantics, the score's role, or the invariants
  without an explicit instruction.
- Commit `.env`, `traces/`, `data/gmail-inbox.json`, `node_modules/`,
  or `dist/`. Check `git status` before any push; the repo must be
  public for submission.
- Present mock/test scores as Ember scores; always quote sample size, difficulty tier, and objectives alongside any gated number.
- Add a dashboard as the main feature, real payments/sends/calendar
  changes, or a broader Gmail scope.
