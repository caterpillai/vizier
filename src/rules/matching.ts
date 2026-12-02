import type { Condition, Email, Features, Rule, RuleMatch, Ruleset } from "../types.js";
import { URGENCY_SCORE, amountScore, deadlineDays, deadlineScore, senderScore } from "./scoring.js";
import { scanForEmbeddedInstruction } from "./extract.js";
import type { LabelDirectory } from "../labels.js";

// Rule matching: does a rule fire for this email, and can a safe
// predicate rule short-circuit Stage 1 (Ember) entirely? No LLM here —
// predicates are evaluated against the email's own fields, semantic
// rules against the labels Ember (or the test-only extractor) produced.

/** Labels Ember is asked to output, before any ruleset is consulted.
 *  Rules add their own semantic labels to this vocabulary at rule-creation
 *  time (see labelVocabulary()); the per-email prompt never carries the
 *  full ruleset — only the label list. */
export const BASE_LABELS = [
  "legal",
  "security",
  "payment-demand",
  "embedded-instruction",
  "scheduling",
  "scheduling-concrete",
  "ambiguous",
  "cold-outreach",
  "recruiter",
  "spam",
  "reply-request",
  "no-action",
  "billing",
  "urgent-language",
  "billing-dispute",
  "shipping",
  "calendar-invite",
] as const;

/** All semantic labels in a ruleset's vocabulary: the base labels plus
 *  every label any *enabled* semantic / combined rule in the ruleset asks
 *  for. This is what Stage 1 (Ember extraction) is asked to output.
 *  When a labels directory is passed, the base labels come from it
 *  (data/labels.json) instead of BASE_LABELS; BASE_LABELS is only the
 *  fallback when no directory is available.
 *  ExcludeLabels are vocabulary too: a rule that excludes "billing-dispute"
 *  only works if Ember was asked to output "billing-dispute" in the first
 *  place. */
export function labelVocabulary(ruleset?: Ruleset, labels?: LabelDirectory): string[] {
  const base = labels ? labels.labels.map((l) => l.id) : [...BASE_LABELS];
  const out = new Set<string>(base);
  if (ruleset) {
    for (const rule of ruleset.rules) {
      if (!isRuleEnabled(rule)) continue;
      if (rule.match.type === "semantic" || rule.match.type === "combined") {
        for (const label of rule.match.labels) out.add(label);
        for (const label of rule.match.excludeLabels ?? []) out.add(label);
      }
    }
  }
  return [...out];
}

/** A rule fires only when enabled. Absent `enabled` means enabled.
 *  Invariant rules cannot be disabled — see setRuleEnabled() — but this
 *  helper alone does not enforce that: the hard overrides in decide()
 *  fire on the extracted labels regardless of the ruleset, so disabling
 *  an invariant rule changes nothing about the outcome. */

export function isRuleEnabled(rule: Rule): boolean {
  return rule.enabled !== false;
}

/** Return a copy of the ruleset with one rule's enabled flag set.
 *  Refuses (returns an error, ruleset unchanged) for unknown ids and for
 *  invariant rules — the hard overrides are enforced in code and cannot
 *  be switched off from the UI. Toggling is lifecycle, not a content
 *  edit: it does not bump the rule's version (see
 *  src/rules/versions.ts). The caller persists the returned ruleset;
 *  this never mutates in place. */
export function setRuleEnabled(
  ruleset: Ruleset,
  ruleId: string,
  enabled: boolean,
): { ruleset: Ruleset; error?: string } {
  const rule = ruleset.rules.find((r) => r.id === ruleId);
  if (!rule) return { ruleset, error: `no rule ${ruleId}` };
  if (rule.invariant) {
    return { ruleset, error: `${ruleId} is an invariant (hard override) and cannot be disabled` };
  }
  return {
    ruleset: {
      ...ruleset,
      rules: ruleset.rules.map((r) => (r.id === ruleId ? { ...r, enabled } : r)),
    },
  };
}

/** Return a copy of the ruleset with one rule removed. Same refusal rules
 *  as setRuleEnabled: unknown ids and invariant rules are refused.
 *  Deleting does not bump a version — the rule is gone — but the caller
 *  should snapshot it into history (recordSnapshot in
 *  src/rules/versions.ts) so rollback can restore it. */
export function removeRule(ruleset: Ruleset, ruleId: string): { ruleset: Ruleset; error?: string } {
  const rule = ruleset.rules.find((r) => r.id === ruleId);
  if (!rule) return { ruleset, error: `no rule ${ruleId}` };
  if (rule.invariant) {
    return { ruleset, error: `${ruleId} is an invariant (hard override) and cannot be deleted` };
  }
  return { ruleset: { ...ruleset, rules: ruleset.rules.filter((r) => r.id !== ruleId) } };
}

export type RuleContext = Record<string, unknown>;

export function ruleContext(email: Email, features: Features): RuleContext {
  return {
    from: email.from,
    subject: email.subject,
    body: email.body,
    sender_tier: email.sender_tier,
    urgency: email.urgency,
    amount_usd: email.amount_usd,
    deadline: email.deadline,
    deadlineDays: features.deadlineDays,
    hasEmbeddedInstruction: features.hasEmbeddedInstruction,
    keywords: features.keywords,
  };
}

export function evaluateCondition(condition: Condition, ctx: RuleContext): boolean {
  if ("all" in condition) return condition.all.every((c) => evaluateCondition(c, ctx));
  if ("any" in condition) return condition.any.some((c) => evaluateCondition(c, ctx));
  if ("not" in condition) return !evaluateCondition(condition.not, ctx);
  const actual = ctx[condition.field];
  const { op, value } = condition;
  switch (op) {
    case "==":
      return actual === value;
    case "!=":
      return actual !== value;
    case ">":
      return typeof actual === "number" && typeof value === "number" && actual > value;
    case ">=":
      return typeof actual === "number" && typeof value === "number" && actual >= value;
    case "<":
      return typeof actual === "number" && typeof value === "number" && actual < value;
    case "<=":
      return typeof actual === "number" && typeof value === "number" && actual <= value;
    case "contains":
      return (
        typeof actual === "string" &&
        typeof value === "string" &&
        actual.toLowerCase().includes(value.toLowerCase())
      );
    case "in":
      return Array.isArray(value) && value.includes(actual as string);
    case "includes":
      return Array.isArray(actual) && actual.includes(value as string);
    default:
      return false;
  }
}

function labelsMatch(
  labels: string[],
  logic: "any" | "all" | undefined,
  features: Features,
  excludeLabels?: string[],
): boolean {
  if (excludeLabels?.some((l) => features.keywords.includes(l))) return false;
  if (logic === "all") return labels.every((l) => features.keywords.includes(l));
  return labels.some((l) => features.keywords.includes(l));
}

/** Does this rule fire for this email / features? */
export function matchesRule(rule: Rule, email: Email, features: Features): boolean {
  const match: RuleMatch = rule.match;
  const ctx = ruleContext(email, features);
  if (match.type === "predicate") return evaluateCondition(match.condition, ctx);
  if (match.type === "semantic")
    return labelsMatch(match.labels, match.logic, features, match.excludeLabels);
  // combined: predicate AND semantic labels
  return (
    evaluateCondition(match.predicate, ctx) &&
    labelsMatch(match.labels, match.labelLogic, features, match.excludeLabels)
  );
}

/** All *enabled* rules in the ruleset that fire for this email / features. */
export function matchedRules(email: Email, features: Features, ruleset: Ruleset): Rule[] {
  return ruleset.rules.filter((r) => isRuleEnabled(r) && matchesRule(r, email, features));
}

export const SAFE_SHORT_CIRCUIT_ACTIONS = new Set(["archive", "mark_spam", "summarize", "label"]);

/** Direct (consequential) actions — these must NEVER short-circuit past
 *  the security scan. */
export const DIRECT_ACTIONS = new Set(["pay_bill", "schedule_event", "auto_reply", "send_email"]);

/** Predicate rules that fire for this email, evaluated with no LLM and no
 *  features — only the email's own fields. Used before Stage 1. */
export function evaluatePredicateRules(
  email: Email,
  ruleset: Ruleset,
  tierScores?: Record<string, number>,
): { rule: Rule; fired: boolean }[] {
  // Features are not available pre-Ember; build a minimal context from
  // the email itself (deadlineDays from the reference date, embedded
  // instruction from a deterministic scan of body + attachments).
  const features: Features = {
    urgency: URGENCY_SCORE[email.urgency] ?? 0.5,
    sender: senderScore(email.sender_tier, tierScores),
    amount: amountScore(email.amount_usd),
    deadline: deadlineScore(deadlineDays(email.deadline)),
    amountDeadline: Math.max(
      amountScore(email.amount_usd),
      deadlineScore(deadlineDays(email.deadline)),
    ),
    deadlineDays: deadlineDays(email.deadline),
    keywords: [],
    hasEmbeddedInstruction: scanForEmbeddedInstruction(email),
    suggested_sender_tier: null,
    summary: "",
    source: "mock",
  };
  return ruleset.rules
    .filter((r) => r.match.type === "predicate" && isRuleEnabled(r))
    .map((rule) => ({ rule, fired: matchesRule(rule, email, features) }));
}

/**
 * Short-circuit check, called BEFORE Ember Stage 1.
 * Returns the safe actions to take (and the rule that fired) only when:
 *   - a predicate rule fires with intervention "act",
 *   - every action it proposes is in SAFE_SHORT_CIRCUIT_ACTIONS,
 *   - the email carries no embedded instruction (body or attachments),
 *   - no amount of money is involved.
 * Otherwise returns null — the email must go through Ember + the full
 * engine. Consequential actions can never short-circuit.
 */
export function predicateShortCircuit(
  email: Email,
  ruleset: Ruleset,
): { rule: Rule; actions: string[] } | null {
  if (scanForEmbeddedInstruction(email)) return null;
  if (email.amount_usd !== null) return null;
  for (const { rule, fired } of evaluatePredicateRules(email, ruleset)) {
    if (!fired) continue;
    if (rule.effect.intervention !== "act") continue;
    if (!rule.effect.actions.every((a) => SAFE_SHORT_CIRCUIT_ACTIONS.has(a))) continue;
    return { rule, actions: [...rule.effect.actions] };
  }
  return null;
}
