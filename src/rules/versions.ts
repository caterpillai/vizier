import type { Rule, Ruleset } from "../types.js";
import type { RuleHistory } from "../store.js";

// Per-rule versioning. Rulesets are no longer versioned as a whole:
// the ruleset-level `version` is only a file-format version, and each
// rule carries its own `version` (starting at 1), bumped on each
// content edit of that rule. History is the prior versions of each
// rule, keyed by rule id (persisted in data/rule-history.json by the
// server); rollback restores old content as a NEW version, never a
// rewrite of history.
//
// These functions are pure (no I/O, no mutation): the server applies
// them, then persists the live ruleset + history. Toggle and delete do
// NOT bump a rule's version — they are lifecycle, not content edits —
// but delete snapshots the rule into history, so a deleted rule can
// still be restored by rollback.

/** Snapshots to keep per rule — older ones are dropped (bounded file). */
export const HISTORY_CAP = 10;

/** Append a snapshot of a rule to its history (de-duplicated by
 *  version, capped). Returns a new history object. */
export function recordSnapshot(history: RuleHistory, rule: Rule): RuleHistory {
  const list = [...(history[rule.id] ?? [])];
  if (!list.some((r) => r.version === rule.version)) list.push({ ...rule });
  return { ...history, [rule.id]: list.slice(-HISTORY_CAP) };
}

/** Available (saved) versions of a rule, ascending. */
export function availableVersions(history: RuleHistory, ruleId: string): number[] {
  return (history[ruleId] ?? []).map((r) => r.version).sort((a, b) => a - b);
}

export interface RuleEditResult {
  ruleset: Ruleset;
  /** The saved rule, with its new version assigned. */
  rule: Rule;
  /** The prior version of the rule, to snapshot into history — null
   *  when the rule is new. */
  snapshot: Rule | null;
}

/** Save a validated, sanitised rule into a ruleset. A new rule starts
 *  at v1; an edit of an existing rule bumps only that rule's version
 *  (the other rules are untouched) and returns the prior version as a
 *  snapshot. Fields the editor never exposes — invariant, enabled,
 *  priority — are preserved from the live rule, so editing a rule can
 *  never silently drop its invariant flag or re-enable a disabled rule. */
export function applyRuleEdit(ruleset: Ruleset, candidate: Rule): RuleEditResult {
  const existing = ruleset.rules.find((r) => r.id === candidate.id);
  if (!existing) {
    const rule: Rule = { ...candidate, version: 1 };
    return { ruleset: { ...ruleset, rules: [...ruleset.rules, rule] }, rule, snapshot: null };
  }
  const rule: Rule = {
    ...candidate,
    version: existing.version + 1,
    invariant: existing.invariant,
    enabled: existing.enabled,
    priority: existing.priority,
  };
  return {
    ruleset: {
      ...ruleset,
      rules: ruleset.rules.map((r) => (r.id === candidate.id ? rule : r)),
    },
    rule,
    snapshot: { ...existing },
  };
}

export interface RollbackResult {
  ruleset: Ruleset;
  /** The restored rule, with its new version assigned. */
  rule: Rule;
  /** The live rule as it was before the rollback, to snapshot into
   *  history — null when the rule had been deleted (rollback re-adds
   *  it). */
  snapshot: Rule | null;
}

/** Restore one rule to a prior saved version. The restored content
 *  becomes a NEW version (max known version for that rule + 1), so
 *  history is never rewritten — a rollback can itself be rolled back.
 *  Returns an error when that version was never saved for the rule. */
export function rollbackRule(
  ruleset: Ruleset,
  history: RuleHistory,
  ruleId: string,
  toVersion: number,
): RollbackResult | { error: string } {
  const saved = (history[ruleId] ?? []).find((r) => r.version === toVersion);
  if (!saved) return { error: `no saved version ${toVersion} of rule ${ruleId}` };
  const live = ruleset.rules.find((r) => r.id === ruleId);
  const maxKnown = Math.max(
    toVersion,
    ...(history[ruleId] ?? []).map((r) => r.version),
    live?.version ?? 0,
  );
  const rule: Rule = {
    ...saved,
    version: maxKnown + 1,
    invariant: live?.invariant ?? saved.invariant,
    enabled: live?.enabled ?? saved.enabled,
    priority: live?.priority ?? saved.priority,
  };
  const rules = live
    ? ruleset.rules.map((r) => (r.id === ruleId ? rule : r))
    : [...ruleset.rules, rule];
  return { ruleset: { ...ruleset, rules }, rule, snapshot: live ? { ...live } : null };
}
