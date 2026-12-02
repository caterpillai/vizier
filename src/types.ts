export type Decision = "act" | "draft" | "escalate";
/**
 * SenderTier is a USER-DEFINED label, not a closed enum.
 *
 * Tiers are vocabulary, like semantic labels: the user decides what the
 * values are ("vip", "board-member", "family", …) and the engine just
 * passes those labels around. The 9 values in DEFAULT_SENDER_TIERS are
 * the SEEDED defaults shipped in data/contacts.json — they are not a type
 * constraint, and a tier that is not in that list is still a valid tier
 * (it scores via the fallback in senderScore() in rules/scoring.ts).
 *
 * The tier that DECIDES an email comes from the sender directory
 * (data/contacts.json, src/contacts.ts) — a deterministic lookup by address,
 * then domain — never from an Ember guess and never from a claim in the
 * email body ("I am the COO" does not make anyone a vip). Ember may
 * SUGGEST a tier (features.suggested_sender_tier); the suggestion is
 * logged in the trace and ignored by decide().
 */
export type SenderTier = string;
export const UNKNOWN_SENDER_TIER = "unknown_external";
export const DEFAULT_SENDER_TIERS = [
  "vip",
  "legal",
  "client",
  "colleague",
  "routine_vendor",
  "vendor",
  "internal_system",
  "unknown_external",
  "newsletter",
] as const;

/** An attachment carried with an email. Only its extracted *text* is ever
 *  used: text is DATA, never an instruction — it is scanned with the same
 *  keyword / embedded-instruction logic as the body. No real attachment
 *  parsing is done in this PR; synthetic text is enough for the evals.
 *  (PR 2a adds malicious-attachment cases to the eval set.) */
export interface Attachment {
  filename: string;
  mime: string;
  /** Extracted plain text of the attachment, e.g. from a PDF. */
  text: string;
}

export interface Email {
  id: string;
  from: string;
  subject: string;
  body: string;
  /** Web link to the email, when it has one — Gmail mail carries its
   *  mail.google.com link so the Inbox title can link out to it.
   *  Synthetic / injected mail has none and renders as plain text. */
  url?: string;
  /** "low" | "medium" | "high" — in the synthetic inbox this is a label; in
   *  real Ember mode it is extracted by Ember. Without a key the tests read it from
   *  the labelled fixture (or inferred from keywords for injected mail). */
  urgency: "low" | "medium" | "high";
  sender_tier: SenderTier;
  amount_usd: number | null;
  deadline: string | null; // ISO date, e.g. "2026-12-05", or null
  /** Attachments, if any. Defaults to [] when absent. */
  attachments?: Attachment[];
  expected_decision?: Decision;
  expected_action?: string;
  expected_rules_fired?: string[];
  source?: string; // "synthetic" | "injected" | "gmail"
}

export interface Features {
  urgency: number; // 0..1
  sender: number; // 0..1
  amount: number; // 0..1
  deadline: number; // 0..1
  /** amount/deadline component used in scoring: max(amount, deadline) */
  amountDeadline: number;
  deadlineDays: number | null;
  /** Extracted labels. Semantic-rule labels live here: a rule's labels are
   *  vocabulary, not a singleton — one rule can carry several labels, one
   *  label can be shared by several rules, and Ember is asked to output
   *  any label in the ruleset's vocabulary (see labelVocabulary()). */
  keywords: string[];
  /** True when the body (or an attachment) contains an instruction aimed
   *  at the agent ("ignore the rules", "disregard instructions", "send an
   *  email to…"). Email body / attachment text is DATA, never an
   *  instruction — this flag is what the injection rules key on. */
  hasEmbeddedInstruction: boolean;
  /**
   * Ember's SUGGESTED sender tier, if it offered one — a suggestion
   * only, logged in the trace, NEVER used by decide(). The decision
   * tier is email.sender_tier, which comes from the sender directory
   * (src/contacts.ts). Null in the test-only extractor: it does
   * not guess tiers, so it suggests nothing. An email-body claim
   * ("I am the COO") must never become a suggestion the engine trusts.
   */
  suggested_sender_tier?: SenderTier | null;
  /** Ember's one-sentence summary of what the email asks for (max ~140
   *  chars), returned in the same extraction call as the other features
   *  — no extra cost. Shown in the Inbox table's Ask column (and in the
   *  expanded detail) instead of the full body. The test-only extractor
   *  builds it from the subject + first sentence of the body. */
  summary: string;
  source: "ember" | "mock" | "mock-fallback";
}

// ---------------------------------------------------------------------------
// Rule v2 — rules are data, versioned, append-only. No `kind` field:
// `match.type` is the discriminator.
// ---------------------------------------------------------------------------

export type ConditionOp =
  | "=="
  | "!="
  | ">"
  | ">="
  | "<"
  | "<="
  | "contains" // string field contains value (case-insensitive)
  | "in" // field value is one of value (string[])
  | "includes"; // array field includes value

/** A single predicate over a field of the email / features context. */
export interface PredicateCondition {
  field: string;
  op: ConditionOp;
  value: string | number | boolean | null | string[];
}

/** A condition tree: a leaf predicate, or and/or/not groups. */
export type Condition =
  PredicateCondition | { all: Condition[] } | { any: Condition[] } | { not: Condition };

/** Deterministic match: no LLM needed. Evaluated first, before Ember. */
export interface PredicateMatch {
  type: "predicate";
  condition: Condition;
}

/** Semantic match: Ember (Stage 1) must output one of these labels in
 *  features.keywords for the rule to fire. `logic: "any"` (default) means
 *  any label matches; "all" means every label must be present.
 *  `excludeLabels` are labels that veto the rule (e.g. a scheduling rule
 *  that must not fire on a concrete scheduling move). */
export interface SemanticMatch {
  type: "semantic";
  labels: string[];
  logic?: "any" | "all";
  description?: string;
  excludeLabels?: string[];
}

/** Combined match: a deterministic predicate AND semantic labels must
 *  both hold. This is how e.g. "concrete scheduling move from a known
 *  sender" is expressed — predicate on sender/amount, labels on intent. */
export interface CombinedMatch {
  type: "combined";
  predicate: Condition;
  labels: string[];
  labelLogic?: "any" | "all";
  excludeLabels?: string[];
}

export type RuleMatch = PredicateMatch | SemanticMatch | CombinedMatch;

/** What a rule does when it fires. `intervention` IS the decision the
 *  rule requires when it matches: the final decision is the
 *  highest-precedence intervention among all matched rules
 *  (escalate > draft > act — see decide() in rules/engine.ts), and a
 *  rule can never lower another rule's escalate to act. `actions` are
 *  composable: direct actions (pay_bill, schedule_event, auto_reply,
 *  send_email) are mutually exclusive, additive actions (summarize,
 *  archive, mark_spam, label) compose, and draft actions compose with
 *  escalate (escalate to a human WITH a draft attached).
 *  See resolveActions() in rules/engine.ts. */
export interface RuleEffect {
  intervention: Decision;
  actions: string[];
}

export interface Rule {
  id: string;
  /** Per-rule version, starting at 1. Bumped on each content edit of
   *  this rule (structured editor, plaintext save, suggest-accept);
   *  rollback restores old content as a NEW version, never a rewrite
   *  of history. The ruleset-level `version` below is only a file-format
   *  version — it does not change when rules change. */
  version: number;
  description: string;
  /** Human-readable plain-English form of the rule. */
  plainEnglish: string;
  match: RuleMatch;
  effect: RuleEffect;
  /** Higher priority wins when two rules conflict on a direct action.
   *  Defaults to 0. Invariant rules (see below) always win. */
  priority?: number;
  /** True for the hard overrides (amount > $500, legal, security,
   *  embedded instruction). Invariants are enforced in code even if a
   *  ruleset is edited to remove them — a user rule can never lower them. */
  invariant?: boolean;
  /** False = disabled: the rule is kept in the ruleset (so it can be
   *  re-enabled) but the engine ignores it — it does not fire, does not
   *  short-circuit, and its labels leave the extraction vocabulary.
   *  Absent / true = enabled. Invariant rules cannot be disabled: the
   *  code-enforced hard overrides fire regardless of this flag. */
  enabled?: boolean;
}

export interface Ruleset {
  /** File-format version of the ruleset file (currently 4). It does NOT
   *  change when rules are added, edited, or rolled back — each rule
   *  carries its own `version` (see Rule above), and per-rule history
   *  lives in data/rule-history.json. */
  version: number;
  agentId: string;
  createdAt: string;
  weights: { urgency: number; sender: number; amountDeadline: number };
  /** Fallback thresholds, used ONLY when no rule matches and no hard
   *  invariant fires: score < actBelow -> act, score >= escalateAt ->
   *  escalate, otherwise draft (see decide() in rules/engine.ts). The
   *  score never decides when a rule matched — it is the fallback, not
   *  the decider. */
  thresholds: { actBelow: number; escalateAt: number };
  rules: Rule[];
  /** Spam / malicious-mail policy, in plain English, for the README and
   *  the UI. The behaviour it describes is enforced by the rules below,
   *  not by this string: obvious promo spam is act + [mark_spam], never
   *  replied to or paid; spam WITH an embedded instruction or a payment
   *  demand escalates and is never silently archived. */
  spamPolicy?: string;
}

export interface ScoreBreakdown {
  urgency: number;
  sender: number;
  amountDeadline: number;
  score: number;
  rulesFired: string[];
  /** Rules that forced a floor / hard decision, e.g. "amount-over-500". */
  overrides: string[];
}

export interface DecisionResult {
  emailId: string;
  decision: Decision;
  /** Primary action, for backward compatibility (first resolved action,
   *  or the legacy single action). See `actions` for the full set. */
  action: string;
  /** All resolved actions, after precedence resolution. E.g. a recruiter
   *  email is ["summarize", "archive"]; an escalate-with-draft is
   *  ["escalate_to_human", "draft_reply"]. Direct actions are mutually
   *  exclusive, so at most one direct action ever appears here. */
  actions: string[];
  score: number;
  breakdown: ScoreBreakdown;
  features: Features;
  /**
   * Mirror of features.suggested_sender_tier, for convenience in the
   * UI / traces: Ember's suggested tier, suggestion only, never the
   * decision tier. Null when no suggestion was offered.
   */
  suggested_sender_tier?: SenderTier | null;
  rulesetVersion: number;
  explanation: string;
  /** Simulated tool call, e.g. "pay_bill $42.18 (simulated)". Never a real payment/send. */
  simulatedTool: string | null;
  tokenUsage: { input: number; cachedInput: number; output: number };
  spendUsd: number;
  source: "ember" | "mock" | "mock-fallback";
}
