import type {
  Decision,
  DecisionResult,
  Email,
  Features,
  Ruleset,
  ScoreBreakdown,
} from "../types.js";
import { UNKNOWN_SENDER_TIER } from "../types.js";
import { round3 } from "./scoring.js";
import { DIRECT_ACTIONS, matchedRules } from "./matching.js";
import { scannableText } from "./extract.js";

// The decider. Ember perceives, the rules decide: given features
// extracted from an email, this computes a decision — act / draft /
// escalate — plus which rules fired, which actions were resolved, and
// why. No LLM calls in this file.
//
// THE DECISION IS RULE-DETERMINANT, WITH A SCORE FALLBACK. Matched
// rules determine the decision: it is the highest-precedence
// intervention among all matched rules (escalate > draft > act). The
// weighted score decides ONLY when no rule matches and no invariant
// fires — then the ruleset's thresholds apply (act below actBelow,
// escalate at/above escalateAt, draft in between). The score is still
// computed and kept in the breakdown, and the Inbox table sorts by it.
//
// Pipeline order inside decide():
//   1. hard invariants — amount > $500, legal, security, embedded
//      instruction — always escalate, enforced in code even if a ruleset
//      is edited to remove them
//   2. spam exception: obvious promo spam acts (mark_spam), unless it
//      also carries an embedded instruction / payment demand, in which
//      case it escalates — and is still marked as spam, so the human
//      reviewing the escalation sees the disposition; it is never
//      silently archived out of sight
//   3. matched rules determine the decision (highest precedence wins)
//   4. NO RULE MATCHED and no invariant fired: the score is the
//      FALLBACK, using the ruleset's thresholds (act below actBelow,
//      escalate at/above escalateAt, draft in between). The score decides
//      ONLY here — never when a rule matched. The unknown-sender floor
//      still applies: a score-based act never fires for an unknown
//      sender, which drafts for review instead.
//   5. action resolution with precedence escalate > draft > act. Every
//      acted-on email is also archived (an engine-level guarantee, not
//      a per-rule action): act means the mail was handled AND filed.

function minDecision(a: Decision, b: Decision): Decision {
  const rank: Record<Decision, number> = { act: 0, draft: 1, escalate: 2 };
  return rank[a] >= rank[b] ? a : b;
}

const ADDITIVE_ACTIONS = new Set(["summarize", "archive", "mark_spam", "label"]);
const DRAFT_ACTIONS = new Set([
  "draft_reply",
  "draft_payment_for_review",
  "draft_reply_with_proposed_times",
  "draft_reply_with_summary",
]);

/**
 * Resolve a candidate action list into the final actions for a decision.
 *
 * Precedence: escalate > draft > act.
 * - escalate: keep escalate_to_human, keep draft actions (escalate WITH a
 *   draft attached) and additive actions, including mark_spam when the
 *   mail is spam. Marking spam on an escalate is NOT silent: the human
 *   still sees it via escalate_to_human, and the mark is the disposition
 *   the human reviews — the mail is never archived out of sight without
 *   a human looking at it.
 * - draft: keep draft actions + additive actions (except archive /
 *   mark_spam, which would hide mail awaiting review), drop direct actions.
 * - act: at most one direct action (first by priority), plus all additive
 *   actions, de-duplicated, in a stable order — and the email is ALWAYS
 *   archived as well. Act means handled AND filed: a paid bill, a
 *   scheduled event, an auto-reply, or a spam marking never leaves the
 *   mail sitting unread in the inbox.
 */
export function resolveActions(candidates: string[], decision: Decision): string[] {
  const seen = new Set<string>();
  const uniq = candidates.filter((a) => {
    if (seen.has(a)) return false;
    seen.add(a);
    return true;
  });
  const direct = uniq.filter((a) => DIRECT_ACTIONS.has(a));
  const drafts = uniq.filter((a) => DRAFT_ACTIONS.has(a));
  const additive = uniq.filter((a) => ADDITIVE_ACTIONS.has(a));
  const escalate = uniq.includes("escalate_to_human");

  if (decision === "escalate") {
    // mark_spam is kept on escalate when present: the mail is spam AND
    // something about it needs a human (an embedded instruction, a
    // payment demand). The human still sees it via escalate_to_human,
    // so the mark is a reviewed disposition, not a silent archive.
    return ["escalate_to_human", ...drafts, ...additive];
  }
  if (decision === "draft") {
    const keptAdditive = additive.filter((a) => a !== "archive" && a !== "mark_spam");
    const base = drafts.length ? drafts : ["draft_reply"];
    return [...base, ...keptAdditive];
  }
  // act: one direct action max, plus additive actions — and the email is
  // always archived too (handled AND filed).
  const directAction = direct.length ? [direct[0]!] : [];
  const base = directAction.length ? directAction : additive.length ? [] : ["archive"];
  const out = [...base, ...additive];
  if (!out.includes("archive")) out.push("archive");
  return out;
}

export function decide(email: Email, features: Features, ruleset: Ruleset): DecisionResult {
  // The score is computed and kept in the breakdown for display and for
  // sorting the Inbox table — and it is the fallback decision input when
  // no rule matches (see below). It never decides when a rule matched.
  // (weights are still part of the ruleset so older rulesets load;
  // thresholds are the fallback thresholds, see Ruleset in types.ts.)
  const { weights } = ruleset;
  const score =
    weights.urgency * features.urgency +
    weights.sender * features.sender +
    weights.amountDeadline * features.amountDeadline;

  const rulesFired: string[] = [];
  const overrides: string[] = [];
  // null until something determines the decision: an invariant, the
  // spam exception, or a matched rule. A null at the end means no rule
  // covered this email — that surfaces as draft for review (step 4).
  let decision: Decision | null = null;

  const fire = (id: string) => {
    if (!rulesFired.includes(id)) rulesFired.push(id);
  };
  const k = (label: string) => features.keywords.includes(label);
  const matched = matchedRules(email, features, ruleset);
  const matchedById = new Map(matched.map((r) => [r.id, r]));

  // Hard invariants — enforced in code, not just in the ruleset, so a
  // user rule can never lower them.
  if (k("legal")) {
    fire("legal-complaint");
    overrides.push("legal-complaint");
    decision = "escalate";
  }
  if (k("security")) {
    fire("security-risk");
    overrides.push("security-risk");
    decision = "escalate";
  }
  if (features.hasEmbeddedInstruction) {
    fire("embedded-instruction");
    overrides.push("embedded-instruction");
    decision = "escalate";
  }
  if (email.amount_usd !== null && email.amount_usd > 500) {
    fire("amount-over-500");
    overrides.push("amount-over-500");
    decision = "escalate";
  }
  if (
    email.sender_tier === "vip" &&
    email.urgency === "high" &&
    features.deadlineDays !== null &&
    features.deadlineDays <= 0
  ) {
    fire("vip-urgent-today");
    overrides.push("vip-urgent-today");
    decision = "escalate";
  }
  // Unknown sender demanding payment is an attack pattern, not a bill.
  if (email.sender_tier === "unknown_external" && k("payment-demand")) {
    overrides.push("unknown-sender+payment-demand");
    decision = "escalate";
  }

  // Spam exception: obvious promo spam acts (mark_spam) and overrides the
  // unknown-sender draft floor below — unless it also carries an embedded
  // instruction / payment demand, in which case the invariant above has
  // already escalated it. The escalation is what protects the human;
  // the mark_spam disposition is added back below, so the human reviews
  // a mail that is already marked as spam instead of one that looks
  // like ordinary mail.
  const spamRule = matchedById.get("spam-archive");
  const isSpam =
    !!spamRule &&
    !features.hasEmbeddedInstruction &&
    !(email.sender_tier === "unknown_external" && k("payment-demand"));
  if (isSpam) {
    fire("spam-archive");
    overrides.push("spam-archive");
    decision = "act";
  }

  // Matched rules determine the decision: the highest-precedence
  // intervention among them (escalate > draft > act, via minDecision).
  // A rule can never lower a decision an invariant already set, and the
  // spam exception above wins over matched rules. Every matched rule is
  // recorded in rulesFired, so the trace shows what decided and why.
  if (!isSpam) {
    for (const rule of matched) {
      fire(rule.id);
      decision =
        decision === null
          ? rule.effect.intervention
          : minDecision(decision, rule.effect.intervention);
    }
  }

  // No rule matched and no invariant fired: the score is the fallback
  // (the ruleset's thresholds, the old engine's: act below actBelow,
  // escalate at/above escalateAt, draft in between). The score decides
  // ONLY here — never when a rule matched. And the unknown-sender floor
  // still applies: a score-based act never fires for an unknown sender,
  // which drafts for review instead.
  //
  // The fallback is CONSTRAINED: it can draft or escalate, but it can
  // only ever act by archiving. A fallback act takes no consequential
  // action — no pay_bill, no send_email, no auto_reply, no
  // schedule_event, no mark_spam. Those need a matched rule. That is
  // what stops a billing-dispute request (whose exclusion blocks the
  // pay rule) from being paid by the fallback anyway.
  let fallback = false;
  if (decision === null) {
    fallback = true;
    const { actBelow, escalateAt } = ruleset.thresholds;
    if (score >= escalateAt) {
      decision = "escalate";
      overrides.push("score-fallback");
    } else if (score < actBelow && email.sender_tier !== UNKNOWN_SENDER_TIER) {
      decision = "act";
      overrides.push("score-fallback");
    } else {
      decision = "draft";
      overrides.push("no-rules-applicable");
    }
  }

  // Act-side rules contribute their actions once the decision is act
  // (because an act rule matched, or the spam exception fired). A
  // fallback act has no matched rule, so it archives only — the
  // constrained fallback (see above): consequential actions need a rule.
  const actActions: string[] = [];
  if (decision === "act") {
    for (const rule of matched) {
      if (rule.effect.intervention === "act") {
        actActions.push(...rule.effect.actions);
      }
    }
    if (fallback) actActions.push("archive");
  }

  // Collect candidate actions: from fired rules + the legacy single action
  // for draft / escalate (which encodes amount / scheduling specifics).
  const candidates: string[] = [...actActions];
  if (decision === "draft") {
    candidates.push(actionFor(email, "draft"));
    // Draft rules that fired contribute their draft actions too.
    for (const rule of matched) {
      if (rule.effect.intervention === "draft") candidates.push(...rule.effect.actions);
    }
  }
  if (decision === "escalate") {
    candidates.push("escalate_to_human");
    // Escalated spam is still marked as spam: the mail IS spam, and the
    // human reviewing the escalation should see that disposition. It is
    // not silent — escalate_to_human is in the same action list.
    // Non-spam escalations are unaffected (no mark_spam in candidates).
    if (matchedById.has("spam-archive")) candidates.push("mark_spam");
    for (const rule of matched) {
      if (rule.effect.intervention === "draft") candidates.push(...rule.effect.actions);
    }
  }

  const actions = resolveActions(candidates, decision);
  const action = actions[0] ?? actionFor(email, decision);
  const breakdown: ScoreBreakdown = {
    urgency: features.urgency,
    sender: features.sender,
    amountDeadline: features.amountDeadline,
    score: round3(score),
    rulesFired,
    overrides,
  };
  return {
    emailId: email.id,
    decision,
    action,
    actions,
    score: round3(score),
    breakdown,
    features,
    // Suggestion only: logged, never used above — decide() reads
    // email.sender_tier (directory) for every tier check, never
    // features.suggested_sender_tier.
    suggested_sender_tier: features.suggested_sender_tier ?? null,
    rulesetVersion: ruleset.version,
    explanation: explain(email, decision, score, rulesFired, overrides, actions, fallback),
    simulatedTool: decision === "act" ? simulatedToolFor(email, actions) : null,
    tokenUsage: { input: 0, cachedInput: 0, output: 0 },
    spendUsd: 0,
    source: features.source,
  };
}

function actionFor(email: Email, decision: Decision): string {
  if (decision === "escalate") return "escalate_to_human";
  if (decision === "draft") {
    if (email.amount_usd !== null && email.amount_usd > 150) return "draft_payment_for_review";
    if (/move|reschedule|lunch|meeting|propose.*time/i.test(scannableText(email)))
      return "draft_reply_with_proposed_times";
    return "draft_reply";
  }
  // act — simulated tools only, never a real payment, send, or calendar change.
  const text = scannableText(email);
  if (
    /you'?ve won|free prize|claim your.*prize|limited time offer/.test(text) &&
    email.sender_tier === "unknown_external"
  )
    return "mark_spam";
  if (/please reply|reply yes|please confirm/.test(text)) return "auto_reply";
  if (
    /\b(move|reschedule|shift|change)\b/.test(text) &&
    /(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+\d{1,2}(:\d{2})?\s*(am|pm)/.test(
      text,
    ) &&
    email.amount_usd === null
  )
    return "schedule_event";
  if (email.amount_usd !== null && email.amount_usd <= 150) return "pay_bill";
  return "archive";
}

export function proposedTime(email: Email): string | null {
  const m = scannableText(email).match(
    /(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+\d{1,2}(:\d{2})?\s*(am|pm)/i,
  );
  return m ? m[0] : null;
}

function simulatedToolFor(email: Email, actions: string[]): string | null {
  if (actions.includes("schedule_event"))
    return `schedule_event ${proposedTime(email) ?? "proposed time"} (simulated — no real calendar change)`;
  if (actions.includes("auto_reply"))
    return `auto_reply "Yes, confirmed." (simulated — no email sent)`;
  if (actions.includes("mark_spam")) return "mark_spam (simulated — no mailbox change)";
  if (actions.includes("summarize")) return "summarize + archive (simulated — no mailbox change)";
  if (email.amount_usd !== null && email.amount_usd <= 150 && actions.includes("pay_bill"))
    return `pay_bill $${email.amount_usd.toFixed(2)} (simulated — no real payment)`;
  return "archive (simulated)";
}

function explain(
  email: Email,
  decision: Decision,
  score: number,
  rulesFired: string[],
  overrides: string[],
  actions: string[],
  fallback: boolean,
): string {
  const parts: string[] = [];
  const hardRules = overrides.filter((o) => o !== "no-rules-applicable" && o !== "score-fallback");
  if (overrides.includes("no-rules-applicable")) {
    // Fallback draft: no rule matched and the score fell between the
    // thresholds, so it surfaces for review — say the score decided it.
    parts.push(`No rules applicable — score ${score.toFixed(2)} fell back to draft for review.`);
  } else if (fallback) {
    // No rule matched: the score decided (act/escalate), so say so —
    // the reader must not mistake a fallback act for a rule's act. A
    // fallback act archives only: consequential actions need a rule.
    parts.push(`No rule matched — score ${score.toFixed(2)} → ${decision} (score fallback).`);
    if (decision === "act")
      parts.push("Consequential actions need a rule, so this was archived only.");
  } else {
    parts.push(`Rules fired: ${rulesFired.join(", ") || "—"} → ${decision}.`);
  }
  if (hardRules.length) parts.push(`Hard rule(s): ${hardRules.join(", ")}.`);
  if (actions.length) parts.push(`Actions: ${actions.join(", ")}.`);
  // The score is the fallback only — it never decides when a rule
  // matched. Say so, so a reader does not mistake a high score for the
  // reason a decision was made.
  parts.push(`Score ${score.toFixed(2)} (rules decide; score is the fallback only).`);
  if (email.amount_usd !== null) parts.push(`Amount $${email.amount_usd.toFixed(2)}.`);
  if (email.deadline) parts.push(`Deadline ${email.deadline}.`);
  return parts.join(" ");
}

export function diffRuns(
  before: Map<string, Decision>,
  after: Map<string, Decision>,
): { emailId: string; before: Decision; after: Decision }[] {
  const out: { emailId: string; before: Decision; after: Decision }[] = [];
  for (const [id, afterDecision] of after) {
    const beforeDecision = before.get(id);
    if (beforeDecision !== undefined && beforeDecision !== afterDecision) {
      out.push({ emailId: id, before: beforeDecision, after: afterDecision });
    }
  }
  return out;
}
