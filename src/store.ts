import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Rule, Ruleset } from "./types.js";
import { defaultRuleset } from "./rules/defaults.js";

/**
 * Storage for the live ruleset and per-rule history (JSON files under a
 * data directory). data/ is pure runtime state (gitignored): the seeded
 * ruleset lives in code (src/rules/defaults.ts), the label vocabulary
 * in code (src/labels.ts), the sender directory in code
 * (src/contacts.ts). On first start each one is written to data/ as the
 * live working copy; afterwards the files are the working copies and
 * the code literals are only the seed.
 *
 * Layout (all under the data dir):
 *   rules.json           — the LIVE ruleset: the current version of
 *                          every rule. Seeded from the embedded default
 *                          on first start, persisted on every rule
 *                          mutation (edit, toggle, delete, rollback).
 *   rule-history.json    — per-rule history: prior versions of each
 *                          rule, keyed by rule id (gitignored runtime
 *                          state; missing file = no history yet).
 *   labels.json, contacts.json — same pattern for labels and the
 *                          sender directory.
 *
 * Versioning is PER RULE (see src/rules/versions.ts): each rule
 * carries its own `version`, bumped on each content edit; the
 * ruleset-level `version` is only a file-format version.
 */

/** Per-rule history: prior versions of each rule, oldest first, keyed by
 *  rule id. A rule's history is what rollback restores from; the live
 *  ruleset (data/rules.json) holds only the current version of each rule.
 *  Persisted in data/rule-history.json (gitignored runtime state — it is
 *  created on the first rule edit or delete, and a missing file means
 *  "no history yet"). */
export type RuleHistory = Record<string, Rule[]>;

export async function loadRuleHistory(dir: string): Promise<RuleHistory> {
  try {
    const parsed = JSON.parse(
      await readFile(path.join(dir, "rule-history.json"), "utf8"),
    ) as RuleHistory;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

export async function saveRuleHistory(dir: string, history: RuleHistory): Promise<void> {
  await writeFile(
    path.join(dir, "rule-history.json"),
    JSON.stringify(history, null, 2) + "\n",
    "utf8",
  );
}

/** Persist the live ruleset (current version of every rule) to
 *  data/rules.json — the working copy, seeded from the embedded default
 *  on first start. Called on every rule mutation (edit, toggle, delete,
 *  rollback) so edits survive a restart; a failed write is logged by
 *  the caller, never fatal. */
export async function saveLiveRuleset(dir: string, ruleset: Ruleset): Promise<void> {
  await writeFile(path.join(dir, "rules.json"), JSON.stringify(ruleset, null, 2) + "\n", "utf8");
}

/**
 * Storage for the live ruleset and per-rule history (JSON files under a
 * data directory).
 *
 * The engine (decide() in rules.ts) never knows the backend: it only
 * ever receives a Ruleset object. This module is the seam where JSON is
 * swapped for SQLite later, with no change to the engine, the evals, or
 * the server's run path.
 *
 * Layout (all under the data dir):
 *   rules.json           — the LIVE ruleset: the current version of
 *                          every rule. Seeded from the embedded default
 *                          (src/rules/defaults.ts) on first start,
 *                          persisted on every rule mutation (edit,
 *                          toggle, delete, rollback).
 *   rule-history.json    — per-rule history: prior versions of each
 *                          rule, keyed by rule id (gitignored runtime
 *                          state; missing file = no history yet).
 *   labels.json, contacts.json — same pattern for labels and the
 *                          sender directory (seeds in src/labels.ts and
 *                          src/contacts.ts).
 *
 * Versioning is PER RULE (see src/rules/versions.ts): each rule
 * carries its own `version`, bumped on each content edit; the
 * ruleset-level `version` is only a file-format version.
 */

/** Load the live ruleset for an agent from a data directory.
 *  `dir` is the data/ directory. Reads data/rules.json; if it does not
 *  exist (or is malformed), seeds it from the embedded default
 *  (defaultRuleset) and returns that. Always returns a ruleset — the
 *  app starts with no data/ at all. */
export async function loadSeedRuleset(dir: string, agentId: string): Promise<Ruleset> {
  const liveFile = path.join(dir, "rules.json");
  try {
    const ruleset = JSON.parse(await readFile(liveFile, "utf8")) as Ruleset;
    if (ruleset && typeof ruleset === "object" && Array.isArray(ruleset.rules)) {
      // Rules written before per-rule versioning carry no version — they
      // are v1, the seed version (see Rule.version in types.ts).
      ruleset.rules = ruleset.rules.map((r) => ({
        ...r,
        version: typeof r.version === "number" ? r.version : 1,
      }));
      // The seed is the source of truth for v1; normalise its agent id
      // so a seed written for "email-01" still loads under AGENT_ID.
      return { ...ruleset, agentId };
    }
  } catch {
    // Fall through to seeding from the embedded default.
  }
  const seeded = defaultRuleset(agentId);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(liveFile, JSON.stringify(seeded, null, 2) + "\n", "utf8");
  } catch {
    // Ignore: the in-memory ruleset is what matters for this run.
  }
  return seeded;
}
