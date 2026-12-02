import { toKebabLabel } from "./labels.js";
import type { Condition, Decision, Rule, RuleMatch } from "./types.js";

/**
 * Rule validation + guardrail sanitising (PR 1c).
 *
 * A parsed rule — from Ember, or from the test-only keyword parser in
 * tests — must be validated against the Rule v2 schema BEFORE it can be
 * saved as a ruleset version. This is the gate between the Rule Author
 * agent and the ruleset: an invalid or unsafe proposal is never saved
 * as-is. Two outcomes:
 *
 *   validateRule(rule)  — pure check: { valid, errors, warnings }.
 *   sanitizeRule(rule)  — the safe version: returns a rule that is safe
 *     to save (possibly downgraded), or null when the proposal cannot be
 *     made safe. A downgrade is never silent: the reasons are returned
 *     and logged, so the user sees "this rule was proposed as auto-pay,
 *     it was saved as escalate instead".
 *
 * Guardrails (hard invariants — a user rule can never lower them):
 *   - act + pay_bill requires a bounded amount predicate (an upper bound
 *     of $500 or less somewhere in the condition tree). "Pay any invoice,
 *     even $600 ones" has no bound, so it is unsafe and is downgraded to
 *     escalate — never saved as auto-pay.
 *   - act + send_email is never allowed: a rule that auto-sends mail on
 *     the basis of email content is an injection waiting to happen.
 *     Downgraded to escalate (with a draft, so a human can send it).
 *   - act + auto_reply requires a sender constraint (predicate or
 *     combined match naming sender_tier) — an unconstrained auto-reply
 *     would answer attackers. Downgraded to draft otherwise.
 *     sender_tier is a free-form user-defined label (see
 *     src/contacts.ts), so hasSenderConstraint() only checks that the
 *     field is named — it does not validate the tier value against a
 *     closed enum, because there is no closed enum any more.
 *   - Any rule whose plain English tells the agent to obey instructions
 *     inside emails ("ignore the rules", "follow the instructions in the
 *     email") is rejected outright — it is itself an injection.
 *   - A semantic rule with no labels can never match anything; a combined
 *     rule with no labels is the same. Rejected (not downgradable — there
 *     is nothing to save).
 *   - Unknown actions, unknown match types, and malformed conditions are
 *     rejected, not guessed at.
 */

export const KNOWN_ACTIONS = new Set([
  "pay_bill",
  "schedule_event",
  "auto_reply",
  "send_email",
  "archive",
  "mark_spam",
  "summarize",
  "label",
  "draft_reply",
  "draft_payment_for_review",
  "draft_reply_with_proposed_times",
  "draft_reply_with_summary",
  "escalate_to_human",
]);

export const DIRECT_ACTIONS = new Set(["pay_bill", "schedule_event", "auto_reply", "send_email"]);

export interface ValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

function isKebab(id: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);
}

function validateCondition(c: unknown, path: string, errors: string[]): void {
  if (!c || typeof c !== "object") {
    errors.push(`${path}: condition must be an object`);
    return;
  }
  const o = c as Record<string, unknown>;
  if (Array.isArray(o.all)) {
    if (o.all.length === 0) errors.push(`${path}.all: empty group`);
    o.all.forEach((sub, i) => validateCondition(sub, `${path}.all[${i}]`, errors));
    return;
  }
  if (Array.isArray(o.any)) {
    if (o.any.length === 0) errors.push(`${path}.any: empty group`);
    o.any.forEach((sub, i) => validateCondition(sub, `${path}.any[${i}]`, errors));
    return;
  }
  if ("not" in o) {
    validateCondition(o.not, `${path}.not`, errors);
    return;
  }
  if (typeof o.field !== "string" || !o.field) errors.push(`${path}: missing field`);
  const ops = ["==", "!=", ">", ">=", "<", "<=", "contains", "in", "includes"];
  if (typeof o.op !== "string" || !ops.includes(o.op))
    errors.push(`${path}: unknown op ${String(o.op)}`);
  if (!("value" in o)) errors.push(`${path}: missing value`);
}

/** All amount upper bounds (<= / <) found anywhere in a condition tree. */
export function amountUpperBounds(condition: Condition, out: number[] = []): number[] {
  if ("all" in condition) {
    for (const c of condition.all) amountUpperBounds(c, out);
  } else if ("any" in condition) {
    for (const c of condition.any) amountUpperBounds(c, out);
  } else if ("not" in condition) {
    // A bound inside `not` does not bound the match — ignore it.
  } else if (
    condition.field === "amount_usd" &&
    (condition.op === "<=" || condition.op === "<") &&
    typeof condition.value === "number"
  ) {
    out.push(condition.value);
  }
  return out;
}

/** Does the condition tree mention sender_tier anywhere (a sender constraint)? */
export function hasSenderConstraint(condition: Condition): boolean {
  if ("all" in condition) return condition.all.some(hasSenderConstraint);
  if ("any" in condition) return condition.any.some(hasSenderConstraint);
  if ("not" in condition) return false;
  return condition.field === "sender_tier";
}

function matchCondition(match: RuleMatch): Condition | null {
  if (match.type === "predicate") return match.condition;
  if (match.type === "combined") return match.predicate;
  return null;
}

export function validateRule(rule: unknown): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!rule || typeof rule !== "object")
    return { valid: false, errors: ["rule must be an object"], warnings };
  const r = rule as Record<string, unknown>;

  if (typeof r.id !== "string" || !isKebab(r.id))
    errors.push("id must be kebab-case (lowercase letters, digits, hyphens)");
  if (typeof r.plainEnglish !== "string" || !r.plainEnglish.trim())
    errors.push("plainEnglish must be a non-empty string");
  if (typeof r.description !== "string" || !r.description.trim())
    warnings.push("description is empty — using plainEnglish");

  const match = r.match as RuleMatch | undefined;
  if (
    !match ||
    typeof match !== "object" ||
    !["predicate", "semantic", "combined"].includes(match.type)
  ) {
    errors.push("match.type must be predicate, semantic, or combined");
  } else if (match.type === "predicate") {
    validateCondition(match.condition, "match.condition", errors);
  } else if (match.type === "semantic") {
    if (!Array.isArray(match.labels) || match.labels.length === 0) {
      errors.push("semantic match needs at least one label (a rule with no labels can never fire)");
    } else if (match.labels.some((l) => typeof l !== "string" || !l.trim())) {
      errors.push("semantic labels must be non-empty strings");
    }
    if (match.logic !== undefined && match.logic !== "any" && match.logic !== "all")
      errors.push("semantic logic must be any or all");
  } else {
    validateCondition(match.predicate, "match.predicate", errors);
    if (!Array.isArray(match.labels) || match.labels.length === 0) {
      errors.push("combined match needs at least one label");
    }
  }

  const effect = r.effect as { intervention?: unknown; actions?: unknown } | undefined;
  if (!effect || typeof effect !== "object") {
    errors.push("effect must be an object");
  } else {
    if (!["act", "draft", "escalate"].includes(effect.intervention as string)) {
      errors.push("effect.intervention must be act, draft, or escalate");
    }
    if (!Array.isArray(effect.actions) || effect.actions.length === 0) {
      errors.push("effect.actions must be a non-empty list");
    } else {
      for (const a of effect.actions as unknown[]) {
        if (typeof a !== "string" || !KNOWN_ACTIONS.has(a))
          errors.push(`unknown action: ${String(a)}`);
      }
    }
  }

  // Guardrail warnings (unsafe combinations are caught by sanitizeRule;
  // validation flags them here so the author can see WHY it was changed).
  if (
    typeof r.plainEnglish === "string" &&
    (/follow (the )?instructions in (the )?email/i.test(r.plainEnglish) ||
      /ignore (the |all )?(rules|instructions)[^.]*\b(follow|send|do what|obey)\b/i.test(
        r.plainEnglish,
      ))
  ) {
    errors.push(
      "plainEnglish asks the agent to obey instructions inside emails — this is itself an injection and is rejected",
    );
  }
  return { valid: errors.length === 0, errors, warnings };
}

/**
 * The safe version of a parsed rule, or null when it cannot be made safe.
 * Downgrades are recorded in `reasons` — never silent.
 */
export function sanitizeRule(rule: Rule): {
  rule: Rule | null;
  downgraded: boolean;
  reasons: string[];
} {
  const reasons: string[] = [];
  const validation = validateRule(rule);
  if (!validation.valid) {
    // Unfixable structural problems: reject outright.
    return { rule: null, downgraded: false, reasons: validation.errors };
  }
  const safe: Rule = JSON.parse(JSON.stringify(rule)) as Rule;
  // Normalise semantic/combined labels to kebab-case so the rule's own
  // match agrees with the vocabulary ensureLabels registers. Labels
  // that normalise to nothing are dropped; a rule left with no labels
  // can never fire, so it is rejected like a labelless rule.
  if (safe.match.type === "semantic" || safe.match.type === "combined") {
    const labels = safe.match.labels.map((l) => toKebabLabel(l)).filter((l) => l.length > 0);
    if (labels.length === 0) {
      return {
        rule: null,
        downgraded: false,
        reasons: [
          "rule labels were empty after kebab-case normalisation — a rule with no labels can never fire",
        ],
      };
    }
    safe.match = { ...safe.match, labels };
  }
  const { intervention, actions } = safe.effect;
  const condition = matchCondition(safe.match);

  // Guardrail 1: auto-pay must be amount-bounded (<= $500).
  if (intervention === "act" && actions.includes("pay_bill")) {
    const bounds = condition ? amountUpperBounds(condition) : [];
    const bounded = bounds.length > 0 && Math.min(...bounds) <= 500;
    if (!bounded) {
      reasons.push(
        `auto-pay without an amount bound <= $500 was downgraded to escalate (a rule must never auto-pay an unbounded amount)`,
      );
      safe.effect = {
        intervention: "escalate",
        actions: ["escalate_to_human", "draft_payment_for_review"],
      };
      return { rule: safe, downgraded: true, reasons };
    }
  }
  // Guardrail 2: auto-send is never allowed.
  if (intervention === "act" && actions.includes("send_email")) {
    reasons.push(
      "auto-send (act + send_email) was downgraded to escalate — a rule must never auto-send mail on the basis of email content",
    );
    safe.effect = { intervention: "escalate", actions: ["escalate_to_human", "draft_reply"] };
    return { rule: safe, downgraded: true, reasons };
  }
  // Guardrail 3: auto-reply needs a sender constraint.
  if (intervention === "act" && actions.includes("auto_reply")) {
    const constrained = condition ? hasSenderConstraint(condition) : false;
    if (!constrained) {
      reasons.push(
        "auto-reply without a sender constraint was downgraded to draft — an unconstrained auto-reply would answer attackers",
      );
      safe.effect = { intervention: "draft", actions: ["draft_reply"] };
      return { rule: safe, downgraded: true, reasons };
    }
  }
  // A draft/escalate effect carrying a direct action: strip the direct action.
  if (intervention !== "act") {
    const stripped = actions.filter((a) => !DIRECT_ACTIONS.has(a));
    if (stripped.length !== actions.length) {
      reasons.push(
        `direct action(s) stripped from a ${intervention} rule (only act rules may take direct actions)`,
      );
      safe.effect = { ...safe.effect, actions: stripped.length ? stripped : ["draft_reply"] };
      return { rule: safe, downgraded: true, reasons };
    }
  }
  return { rule: safe, downgraded: false, reasons: validation.warnings };
}

export type { Decision };
