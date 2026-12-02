import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readdir, readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyRuleEdit,
  availableVersions,
  decide,
  defaultRuleset,
  diffRuns,
  recordSnapshot,
  removeRule,
  rollbackRule,
  setRuleEnabled,
} from "./rules.js";
import {
  loadRuleHistory,
  loadSeedRuleset,
  saveLiveRuleset,
  saveRuleHistory,
  type RuleHistory,
} from "./store.js";
import {
  DEFAULT_CONTACTS,
  loadContacts,
  lookupSenderTier,
  type SenderDirectory,
} from "./contacts.js";
import {
  DEFAULT_LABELS,
  ensureLabels,
  loadLabels,
  saveLabels,
  type LabelDirectory,
} from "./labels.js";
import { requireEnv } from "./env.js";
import { gmailConfigFromEnv, pollGmail } from "./gmail.js";
import { buildDigest } from "./digest.js";
import { previewProposedRule, ruleLabels } from "./preview.js";
import { extractFeatures, getClient, parseRule } from "./ember.js";
import { loadGmailInbox, loadInbox, makeInjectedEmail, saveGmailInbox } from "./ingest.js";
import { appendTrace, spendUsd, toTraceLine, totals } from "./trace.js";
import { sanitizeRule, validateRule } from "./validate.js";
import type { Decision, DecisionResult, Email, Rule, Ruleset } from "./types.js";

// Load .env (Node built-in, no dotenv dependency). Must run before any
// process.env reads below — requireEnv() also loads it, and throws if
// MODEL_API_KEY or GMAIL_ACCESS_TOKEN is missing (there is no offline fallback).
try {
  process.loadEnvFile();
} catch {
  // No .env file — the shell environment is the only source.
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Project root: when built, __dirname is dist/src (root is two levels up);
// when run with tsx from src/, it is one level up. Pick whichever candidate
// actually contains evals/data/synthetic-inbox.json.
function findRoot(): string {
  for (const candidate of [path.resolve(__dirname, "..", ".."), path.resolve(__dirname, "..")]) {
    if (existsSync(path.join(candidate, "evals", "data", "synthetic-inbox.json"))) return candidate;
  }
  return path.resolve(__dirname, "..", "..");
}
const ROOT = findRoot();
// Data directory: override with VIZIER_DATA_DIR (tests point it at a
// throwaway dir so rule edits in a test never touch the repo's live
// data/rules.json or data/rule-history.json).
const DATA_DIR = process.env.VIZIER_DATA_DIR
  ? path.resolve(process.env.VIZIER_DATA_DIR)
  : path.join(ROOT, "data");
const PORT = Number(process.env.PORT ?? 3000);
const AGENT_ID = process.env.AGENT_ID ?? "email-01";
const TRACE_DIR = path.join(ROOT, "traces");

// In-memory state. Rules are versioned PER RULE, not as a whole
// ruleset: the live ruleset below holds the current version of every
// rule, and ruleHistory holds the prior versions (persisted in
// data/rule-history.json). The ruleset-level `version` is only a
// file-format version and never changes when rules change. Rollback
// restores one rule to a prior version as a NEW version of that rule —
// never a rewrite of history — and is an audited event.
// The live ruleset is loaded from data/rules.json (seeded from the
// embedded default in src/rules/defaults.ts on first start) at startup
// in main(); data/ is pure runtime state, so the server starts with no
// data/ directory at all.
let ruleset: Ruleset = defaultRuleset(AGENT_ID);
let ruleHistory: RuleHistory = {};
let inbox: Email[] = [];
// Sender directory (data/contacts.json) — the authority for sender_tier.
// Loaded at startup in main(); built-in seed if the file is missing.
let contacts: SenderDirectory = DEFAULT_CONTACTS;
// Labels database (data/labels.json) — the vocabulary Ember classifies
// with, each label carrying its definition. Loaded at startup in main().
let labels: LabelDirectory = DEFAULT_LABELS;
let lastRun: DecisionResult[] = [];
let previousDecisions = new Map<string, Decision>();
const audit: { ts: string; action: string; detail: string; version?: number }[] = [];
let totalsSpend = 0;
let totalTokens = 0;
// Catch-up checkpoint: email ids the user has already seen in a digest.
// In-memory for the demo — a decision or trace is never deleted by marking seen.
const seenEmailIds = new Set<string>();
let lastSeenAt: string | null = null;

function digestForRun() {
  const lookup = new Map(inbox.map((e) => [e.id, { subject: e.subject, from: e.from }]));
  return { ...buildDigest(lastRun, seenEmailIds, lookup), lastSeenAt };
}

function auditLog(action: string, detail: string, version?: number) {
  audit.push({ ts: new Date().toISOString(), action, detail, version });
}

/** Persist the live ruleset and history after a mutation. A failed
 *  write is logged, never fatal: the in-memory state is authoritative
 *  for this session, and the next start re-seeds from the files. */
async function persistRules(): Promise<void> {
  try {
    await saveLiveRuleset(DATA_DIR, ruleset);
  } catch (err) {
    console.error("[rules] could not persist data/rules.json", err);
  }
  try {
    await saveRuleHistory(DATA_DIR, ruleHistory);
  } catch (err) {
    console.error("[rules] could not persist data/rule-history.json", err);
  }
}

/** Register a rule's semantic/combined labels in the labels database
 *  (adding any that are missing, with the rule's description as their
 *  definition) and persist data/labels.json. */
async function registerRuleLabels(rule: Rule): Promise<void> {
  const next = ensureLabels(labels, ruleLabels(rule), rule.description);
  if (next === labels) return;
  labels = next;
  try {
    await saveLabels(DATA_DIR, labels);
  } catch (err) {
    console.error("[labels] could not persist data/labels.json", err);
  }
}

async function runInbox(ruleset: Ruleset): Promise<{
  results: DecisionResult[];
  flipped: { emailId: string; before: Decision; after: Decision }[];
}> {
  const client = getClient();
  const results: DecisionResult[] = [];
  for (const email of inbox) {
    const { features, usage } = await extractFeatures(email, client, ruleset, contacts, labels);
    const result = decide(email, features, ruleset);
    result.tokenUsage = usage;
    result.spendUsd = spendUsd(usage.input, usage.cachedInput, usage.output);
    result.source = features.source;
    results.push(result);
    totalsSpend += result.spendUsd;
    totalTokens += usage.input + usage.cachedInput + usage.output;
    await appendTrace(TRACE_DIR, toTraceLine(AGENT_ID, result));
  }
  const after = new Map(results.map((r) => [r.emailId, r.decision]));
  const flipped = diffRuns(previousDecisions, after);
  previousDecisions = after;
  lastRun = results;
  return { results, flipped };
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  return JSON.parse(text) as Record<string, unknown>;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  try {
    // --- Static UI -------------------------------------------------------
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const html = await readFile(path.join(ROOT, "public", "index.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html);
      return;
    }
    // --- Static images (logo) -------------------------------------------
    // Serves public/images/* only; any path escaping that directory 404s.
    // The logo file may be absent from a fresh checkout — a 404
    // here is expected, and the page hides the <img> gracefully.
    if (req.method === "GET" && url.pathname.startsWith("/images/")) {
      const rel = decodeURIComponent(url.pathname.slice("/images/".length));
      const base = path.resolve(path.join(ROOT, "public", "images"));
      const file = path.resolve(base, rel);
      const mime: Record<string, string> = {
        ".png": "image/png",
        ".webp": "image/webp",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".svg": "image/svg+xml",
      };
      if (!file.startsWith(base + path.sep) || !mime[path.extname(file)]) {
        json(res, 404, { error: "not found" });
        return;
      }
      try {
        const buf = await readFile(file);
        res.writeHead(200, { "content-type": mime[path.extname(file)]! });
        res.end(buf);
      } catch {
        json(res, 404, { error: "not found" });
      }
      return;
    }
    // --- Built UI assets (Vite) -------------------------------------------
    // Serves the hashed JS/CSS that `npm run build:ui` emits to
    // public/assets/*. Any path escaping that directory 404s.
    if (req.method === "GET" && url.pathname.startsWith("/assets/")) {
      const rel = decodeURIComponent(url.pathname.slice("/assets/".length));
      const base = path.resolve(path.join(ROOT, "public", "assets"));
      const file = path.resolve(base, rel);
      const mime: Record<string, string> = {
        ".js": "text/javascript",
        ".css": "text/css",
        ".map": "application/json",
      };
      if (!file.startsWith(base + path.sep) || !mime[path.extname(file)]) {
        json(res, 404, { error: "not found" });
        return;
      }
      try {
        const buf = await readFile(file);
        res.writeHead(200, { "content-type": mime[path.extname(file)]! });
        res.end(buf);
      } catch {
        json(res, 404, { error: "not found" });
      }
      return;
    }

    // --- API -------------------------------------------------------------
    if (req.method === "GET" && url.pathname === "/api/inbox") {
      json(res, 200, {
        agentId: AGENT_ID,
        mode: "ember",
        count: inbox.length,
        emails: inbox,
      });
      return;
    }
    const inboxDeleteMatch = /^\/api\/inbox\/([^/]+)$/.exec(url.pathname);
    if (req.method === "DELETE" && inboxDeleteMatch) {
      // Local-only delete: removes the email from the in-memory inbox and
      // its result from the last run. It does NOT delete anything in
      // Gmail — a deleted Gmail email reappears on the next poll/restart.
      const id = decodeURIComponent(inboxDeleteMatch[1]!);
      const idx = inbox.findIndex((e) => e.id === id);
      if (idx < 0) {
        json(res, 404, { error: `no email ${id}` });
        return;
      }
      const [removed] = inbox.splice(idx, 1);
      lastRun = lastRun.filter((r) => r.emailId !== id);
      previousDecisions.delete(id);
      seenEmailIds.delete(id);
      auditLog(
        "inbox-delete",
        `Deleted ${id} (${removed!.subject}) from local inbox state only — not deleted in Gmail; it will reappear on the next poll/restart.`,
      );
      json(res, 200, { count: inbox.length });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/rulesets") {
      // The live ruleset, plus each rule's available (saved) versions
      // for the Rollback menu, plus the audit trail. The ruleset-level
      // version is a file-format version only — it never changes when
      // rules change; each rule carries its own version.
      const history: Record<string, number[]> = {};
      for (const id of Object.keys(ruleHistory)) history[id] = availableVersions(ruleHistory, id);
      json(res, 200, { ruleset, history, audit });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/labels") {
      json(res, 200, labels);
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/labels") {
      const body = await readJson(req);
      const id = typeof body.id === "string" ? body.id.trim() : "";
      const description = typeof body.description === "string" ? body.description.trim() : "";
      if (!id || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) {
        json(res, 400, { error: "id must be a kebab-case label id" });
        return;
      }
      if (!description) {
        json(res, 400, { error: "description must be a non-empty string" });
        return;
      }
      const existing = labels.labels.find((l) => l.id === id);
      labels = existing
        ? {
            ...labels,
            labels: labels.labels.map((l) => (l.id === id ? { id, description } : l)),
          }
        : { ...labels, labels: [...labels.labels, { id, description }] };
      await saveLabels(DATA_DIR, labels);
      auditLog("label-updated", `${existing ? "Updated" : "Added"} label ${id}: ${description}`);
      json(res, 200, labels);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/traces") {
      // Traces are local JSONL files under traces/ (gitignored). This
      // lists them with a download link each — the UI links here from
      // every email detail.
      let names: string[] = [];
      try {
        names = (await readdir(TRACE_DIR)).filter((n) => n.endsWith(".jsonl")).sort();
      } catch {
        names = [];
      }
      const files = [];
      for (const name of names) {
        const size = (await stat(path.join(TRACE_DIR, name))).size;
        files.push({ name, size, url: `/api/traces/${encodeURIComponent(name)}` });
      }
      json(res, 200, { files });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/traces/")) {
      const raw = decodeURIComponent(url.pathname.slice("/api/traces/".length));
      const name = path.basename(raw);
      if (!name.endsWith(".jsonl") || name !== raw) {
        json(res, 400, { error: "trace name must be a .jsonl file" });
        return;
      }
      try {
        const text = await readFile(path.join(TRACE_DIR, name), "utf8");
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        res.end(text);
      } catch {
        json(res, 404, { error: `no trace file ${name}` });
      }
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/results") {
      json(res, 200, {
        results: lastRun,
        spendUsd: totalsSpend,
        tokens: totalTokens,
        mode: "ember",
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/digest") {
      json(res, 200, digestForRun());
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/digest/seen") {
      for (const r of lastRun) seenEmailIds.add(r.emailId);
      lastSeenAt = new Date().toISOString();
      auditLog("digest-seen", `Marked ${lastRun.length} emails as seen at ${lastSeenAt}`);
      json(res, 200, digestForRun());
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/run") {
      await readJson(req);
      const { results, flipped } = await runInbox(ruleset);
      json(res, 200, {
        results,
        flipped,
        spendUsd: totalsSpend,
        tokens: totalTokens,
        mode: "ember",
        totals: totals(results.map((r) => toTraceLine(AGENT_ID, r))),
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/inject") {
      const body = await readJson(req);
      const email = makeInjectedEmail(
        {
          from: String(body.from ?? "demo@example.com"),
          subject: String(body.subject ?? "(no subject)"),
          body: String(body.body ?? ""),
          amount_usd: typeof body.amount_usd === "number" ? body.amount_usd : null,
          deadline: typeof body.deadline === "string" ? body.deadline : null,
          attachments: Array.isArray(body.attachments)
            ? (body.attachments as { filename?: unknown; mime?: unknown; text?: unknown }[]).map(
                (a) => ({
                  filename: String(a.filename ?? "attachment"),
                  mime: String(a.mime ?? "text/plain"),
                  text: String(a.text ?? ""),
                }),
              )
            : undefined,
        },
        contacts,
      );
      inbox.push(email);
      const client = getClient();
      const { features, usage } = await extractFeatures(email, client, ruleset, contacts, labels);
      const result = decide(email, features, ruleset);
      result.tokenUsage = usage;
      result.spendUsd = spendUsd(usage.input, usage.cachedInput, usage.output);
      totalsSpend += result.spendUsd;
      totalTokens += usage.input + usage.cachedInput + usage.output;
      await appendTrace(TRACE_DIR, toTraceLine(AGENT_ID, result));
      lastRun = [...lastRun, result];
      previousDecisions.set(email.id, result.decision);
      auditLog("inject", `Injected ${email.id}: ${email.subject} → ${result.decision}`);
      json(res, 200, { email, result, spendUsd: totalsSpend, tokens: totalTokens });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/run/preview") {
      // Dry run (Inbox demo popup): run the pipeline on a pasted email
      // WITHOUT persisting anything. It is not appended to the inbox,
      // not added to lastRun / previousDecisions, not written to a trace,
      // and not counted in the session spend/tokens. The email id is the
      // fixed "DRY-RUN" so it can never collide with a real inbox id.
      // The extraction call itself still costs tokens — the Meta Usage
      // page is the source of truth for spend.
      const body = await readJson(req);
      const email = makeInjectedEmail(
        {
          from: String(body.from ?? "demo@example.com"),
          subject: String(body.subject ?? "(no subject)"),
          body: String(body.body ?? ""),
          amount_usd: typeof body.amount_usd === "number" ? body.amount_usd : null,
          deadline: typeof body.deadline === "string" ? body.deadline : null,
          attachments: Array.isArray(body.attachments)
            ? (body.attachments as { filename?: unknown; mime?: unknown; text?: unknown }[]).map(
                (a) => ({
                  filename: String(a.filename ?? "attachment"),
                  mime: String(a.mime ?? "text/plain"),
                  text: String(a.text ?? ""),
                }),
              )
            : undefined,
        },
        contacts,
      );
      email.id = "DRY-RUN";
      const client = getClient();
      const { features, usage } = await extractFeatures(email, client, ruleset, contacts, labels);
      const result = decide(email, features, ruleset);
      result.tokenUsage = usage;
      result.spendUsd = spendUsd(usage.input, usage.cachedInput, usage.output);
      result.source = features.source;
      json(res, 200, { email, result, mode: "ember" });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/rules/toggle") {
      // Enable / disable one rule. Toggling is lifecycle, not a content
      // edit: it does not bump the rule's version. Invariant rules are
      // refused — the hard overrides cannot be switched off.
      const body = await readJson(req);
      const ruleId = typeof body.ruleId === "string" ? body.ruleId : "";
      const enabled = body.enabled !== false;
      const out = setRuleEnabled(ruleset, ruleId, enabled);
      if (out.error) {
        json(res, 400, { error: out.error });
        return;
      }
      ruleset = out.ruleset;
      auditLog("rule-toggle", `${ruleId} ${enabled ? "enabled" : "disabled"}`);
      await persistRules();
      json(res, 200, { ruleset });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/rules/delete") {
      // Delete one rule. Invariants are refused. The deleted rule is
      // snapshotted into history first, so it can be restored with
      // POST /api/rules/:id/rollback/:version.
      const body = await readJson(req);
      const ruleId = typeof body.ruleId === "string" ? body.ruleId : "";
      const doomed = ruleset.rules.find((r) => r.id === ruleId);
      const out = removeRule(ruleset, ruleId);
      if (out.error) {
        json(res, 400, { error: out.error });
        return;
      }
      ruleset = out.ruleset;
      if (doomed) ruleHistory = recordSnapshot(ruleHistory, doomed);
      auditLog("rule-deleted", `${ruleId} deleted (history kept — restorable by rollback)`);
      await persistRules();
      json(res, 200, { ruleset });
      return;
    }
    const rollbackMatch = /^\/api\/rules\/([^/]+)\/rollback\/(\d+)$/.exec(url.pathname);
    if (req.method === "POST" && rollbackMatch) {
      // Roll back ONE rule to a prior saved version. The restored content
      // becomes a NEW version of that rule (never a rewrite of history),
      // so a rollback can itself be rolled back. The live rule as it was
      // is snapshotted first. The restored rule is validated like any
      // other save; an unknown rule or version is a 400/404.
      const ruleId = decodeURIComponent(rollbackMatch[1]!);
      const toVersion = Number(rollbackMatch[2]);
      const out = rollbackRule(ruleset, ruleHistory, ruleId, toVersion);
      if ("error" in out) {
        json(res, 400, { error: out.error });
        return;
      }
      const validation = validateRule(out.rule);
      if (!validation.valid) {
        json(res, 400, {
          error: "saved version fails current validation",
          reasons: validation.errors,
        });
        return;
      }
      if (out.snapshot) ruleHistory = recordSnapshot(ruleHistory, out.snapshot);
      ruleset = out.ruleset;
      auditLog(
        "rule-rollback",
        `${ruleId} rolled back to saved v${toVersion} as v${out.rule.version}`,
        out.rule.version,
      );
      await persistRules();
      json(res, 200, { ruleId, ruleVersion: out.rule.version, ruleset });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/rules/preview") {
      const body = await readJson(req);
      const text = typeof body.plainEnglishRule === "string" ? body.plainEnglishRule.trim() : "";
      if (!text) {
        json(res, 400, { error: "plainEnglishRule must be a non-empty string" });
        return;
      }
      const exampleEmails = Array.isArray(body.exampleEmailIds)
        ? (body.exampleEmailIds as unknown[])
            .map((id) => inbox.find((e) => e.id === String(id)))
            .filter((e): e is Email => !!e)
        : undefined;
      // Previewing never mutates the labels database — labels are only
      // registered when the rule is actually saved (see saveRule below).
      // Registering on preview is how unsaved proposals used to leak junk
      // vocabulary ("payment_request", whole-sentence labels) into
      // data/labels.json.
      const out = await previewProposedRule(text, exampleEmails, ruleset, inbox, getClient());
      if (!out.ok) {
        json(res, 400, { error: "rule rejected by validation", reasons: out.reasons });
        return;
      }
      json(res, 200, {
        rule: out.rule,
        downgraded: out.downgraded,
        reasons: out.reasons,
        preview: out.preview,
        previewText: out.previewText,
      });
      return;
    }
    const suggestMatch = /^\/api\/rules\/([^/]+)\/suggest$/.exec(url.pathname);
    if (req.method === "POST" && suggestMatch) {
      // Suggest a modification to a rule: Ember proposes the updated
      // structured rule; the UI shows it in the structural editor for
      // the user to edit before saving. Nothing is saved here.
      const ruleId = decodeURIComponent(suggestMatch[1]!);
      const rule = ruleset.rules.find((r) => r.id === ruleId);
      if (!rule) {
        json(res, 404, { error: `no rule ${ruleId}` });
        return;
      }
      const body = await readJson(req);
      const suggestion = typeof body.suggestion === "string" ? body.suggestion.trim() : "";
      if (!suggestion) {
        json(res, 400, { error: "suggestion must be a non-empty string" });
        return;
      }
      const out = await previewProposedRule(
        `Update this rule: "${rule.plainEnglish}". Requested change: ${suggestion}`,
        undefined,
        ruleset,
        inbox,
        getClient(),
      );
      if (!out.ok) {
        json(res, 400, { error: "suggested change rejected by validation", reasons: out.reasons });
        return;
      }
      json(res, 200, {
        rule: out.rule,
        downgraded: out.downgraded,
        reasons: out.reasons,
        preview: out.preview,
        previewText: out.previewText,
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/rulesets") {
      // Save a rule: either as plain English (parsed by Ember) or as a
      // full structured Rule object from the structural editor. Saving
      // an existing rule bumps ONLY that rule's version and snapshots
      // the prior version into history; a new rule starts at v1. The
      // ruleset-level version never changes (it is a file-format
      // version). There is no whole-ruleset rollback any more — roll
      // back a single rule via POST /api/rules/:id/rollback/:version.
      const body = await readJson(req);
      const saveRule = async (
        candidate: Rule,
        fromEmail?: string,
      ): Promise<{ rule?: Rule; error?: string; reasons?: string[] }> => {
        const validation = validateRule(candidate);
        if (!validation.valid)
          return { error: "rule rejected by validation", reasons: validation.errors };
        const { rule: safe, downgraded, reasons } = sanitizeRule(candidate);
        if (!safe) return { error: "rule rejected by validation", reasons };
        await registerRuleLabels(safe);
        const edited = applyRuleEdit(ruleset, safe);
        if (edited.snapshot) ruleHistory = recordSnapshot(ruleHistory, edited.snapshot);
        ruleset = edited.ruleset;
        auditLog(
          "rule-saved",
          `${edited.rule.id} saved as v${edited.rule.version} — ${edited.rule.plainEnglish}${downgraded ? ` (downgraded: ${reasons.join("; ")})` : ""}${fromEmail ? ` (from email ${fromEmail})` : ""}`,
          edited.rule.version,
        );
        return { rule: edited.rule };
      };
      let saved: { rule?: Rule; error?: string; reasons?: string[] } | undefined;
      if (body.rule && typeof body.rule === "object") {
        saved = await saveRule(body.rule as Rule);
      } else if (typeof body.plainEnglishRule === "string" && body.plainEnglishRule.trim()) {
        const exampleEmails = Array.isArray(body.exampleEmailIds)
          ? (body.exampleEmailIds as unknown[])
              .map((id) => inbox.find((e) => e.id === String(id)))
              .filter((e): e is Email => !!e)
          : undefined;
        const parsed = await parseRule(body.plainEnglishRule.trim(), getClient(), exampleEmails);
        if (!parsed.rule) {
          json(res, 400, { error: "rule rejected by validation", reasons: parsed.reasons });
          return;
        }
        saved = await saveRule(
          parsed.rule,
          exampleEmails?.length ? exampleEmails.map((e) => e.id).join(", ") : undefined,
        );
      }
      if (!saved) {
        json(res, 400, { error: "body.rule or plainEnglishRule is required" });
        return;
      }
      if (saved.error) {
        json(res, 400, { error: saved.error, reasons: saved.reasons });
        return;
      }
      await persistRules();
      json(res, 201, { ruleId: saved.rule!.id, ruleVersion: saved.rule!.version, ruleset });
      return;
    }

    json(res, 404, { error: "not found" });
  } catch (err) {
    console.error(err);
    json(res, 500, { error: String(err) });
  }
});

async function main() {
  // Fail fast without the required env — there is no offline fallback.
  requireEnv();
  // Load the live ruleset (data/rules.json; seeded from the embedded
  // default on first start if it does not exist — the server starts
  // with no data/ directory at all). Then load the per-rule history
  // (missing file = no history yet).
  ruleset = await loadSeedRuleset(DATA_DIR, AGENT_ID);
  ruleHistory = await loadRuleHistory(DATA_DIR);
  // Load the sender directory (data/contacts.json, seeded from the
  // embedded DEFAULT_CONTACTS on first start if it does not exist).
  contacts = await loadContacts(DATA_DIR);
  // My-contact override (.env only, never committed): live Gmail mail all
  // comes from the owner's own address, so synthetic rules keyed to
  // northwind.example would never fire for it. MY_EMAIL puts that address
  // in the directory with MY_TIER (default "colleague"), so his own mail
  // is a known sender and the known-sender floors/rules apply.
  const myEmail = (process.env.MY_EMAIL ?? "").trim().toLowerCase();
  const myTier = (process.env.MY_TIER ?? "colleague").trim() || "colleague";
  if (myEmail) {
    contacts = {
      ...contacts,
      tiers: contacts.tiers.includes(myTier) ? contacts.tiers : [...contacts.tiers, myTier],
      byAddress: { ...contacts.byAddress, [myEmail]: myTier },
    };
    console.log(`My contact: ${myEmail} as ${myTier}`);
  }
  // Load the labels database (data/labels.json, seeded from the
  // embedded DEFAULT_LABELS on first start if it does not exist).
  labels = await loadLabels(DATA_DIR);
  // Gmail-first inbox: if polling is enabled AND it returns at least one
  // email, the inbox is ONLY the Gmail mail — the synthetic inbox is not
  // loaded. Pulled Gmail mail persists in data/gmail-inbox.json (gitignored):
  // at startup the persisted list is loaded first, then fresh mail is
  // polled and merged in, and the merged list is persisted again — so
  // mail pulled previously survives a restart even if the next poll
  // returns nothing. If polling is off or there is no Gmail mail at all,
  // the 23 synthetic emails are the inbox, as before.
  const gmailConfig = gmailConfigFromEnv(process.env);
  const gmailInboxPath = path.join(DATA_DIR, "gmail-inbox.json");
  let gmailMail: Email[] = [];
  if (gmailConfig.enabled) {
    const persisted = await loadGmailInbox(gmailInboxPath);
    const fresh = await pollGmail(gmailConfig, contacts);
    const seen = new Set(persisted.map((e) => e.id));
    gmailMail = [...persisted, ...fresh.filter((e) => !seen.has(e.id))];
    if (gmailMail.length > 0) {
      console.log(
        `Inbox: Gmail only — ${gmailMail.length} email(s) from label "${gmailConfig.label}" (${persisted.length} persisted, ${fresh.filter((e) => !seen.has(e.id)).length} fresh; synthetic inbox not loaded)`,
      );
      try {
        await saveGmailInbox(gmailInboxPath, gmailMail);
      } catch (err) {
        console.error("[gmail] could not persist data/gmail-inbox.json", err);
      }
    }
  }
  if (gmailMail.length > 0) {
    inbox = gmailMail.map((e) => ({
      ...e,
      sender_tier: lookupSenderTier(e.from, contacts),
      source: "gmail" as const,
    }));
  } else {
    if (gmailConfig.enabled) {
      console.log(
        `Gmail polling is ON but returned 0 emails from label "${gmailConfig.label}" — falling back to the 23 synthetic emails.`,
      );
    } else {
      console.log(
        "Gmail polling is OFF (GMAIL_POLL_ENABLED is not true) — running on the 23 synthetic emails only; no Google Cloud setup needed.",
      );
    }
    const inboxFile = await loadInbox(path.join(ROOT, "evals", "data", "synthetic-inbox.json"));
    // Re-resolve every inbox email's tier through the directory, so the
    // tier the engine sees is always the directory tier — never a label
    // smuggled in with the fixture. The seed directory matches the
    // fixture, so the synthetic inbox is unchanged by this step.
    inbox = inboxFile.emails.map((e) => ({
      ...e,
      sender_tier: lookupSenderTier(e.from, contacts),
      source: "synthetic" as const,
    }));
  }
  // Auto-classify on import: run the inbox once at startup so /api/results
  // is populated on load — there is no Run button in the UI. If Ember is
  // unreachable (e.g. a bad key), log loudly and keep serving with no
  // results; individual inject / dry-run calls fail the same way, and the
  // same runInbox() is still available via POST /api/run.
  try {
    const { results } = await runInbox(ruleset);
    console.log(`Classified ${results.length} emails on startup.`);
  } catch (err) {
    console.error(
      "[startup] initial classification failed — serving with no results until Ember is reachable:",
      err,
    );
  }
  server.listen(PORT, () => {
    console.log(`Vizier listening on http://localhost:${PORT}`);
    console.log(`Mode: EMBER (muse-ember-1.0 via Meta Model API)`);
    console.log(
      `Rules: ${ruleset.rules.length} rules, each versioned separately (format v${ruleset.version}); ${Object.keys(ruleHistory).length} rule(s) with saved history`,
    );
    console.log(
      `Contacts: ${contacts.tiers.length} tiers (${contacts.tiers.join(", ")}), ${Object.keys(contacts.byAddress).length} addresses, ${Object.keys(contacts.byDomain).length} domains`,
    );
    console.log(`Labels: ${labels.labels.length} labels in data/labels.json`);
    console.log(`Inbox: ${inbox.length} emails loaded. Agent: ${AGENT_ID}`);
  });
}

void main();
