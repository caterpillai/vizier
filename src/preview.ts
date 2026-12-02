import type OpenAI from "openai";
import { parseRule } from "./ember.js";
import { formatPreview, previewRuleImpact, type DiffPreview } from "./diff.js";
import type { Email, Rule, Ruleset } from "./types.js";

/**
 * Dry-run rule preview (Rules tab).
 *
 * Shared by POST /api/rules/preview and (via the same parse path)
 * POST /api/rulesets: parse a plain-English rule with the Rule Author
 * agent, validate + sanitise it, then show what it WOULD do against the
 * current inbox before anything is saved. A rejected proposal returns
 * ok:false with the guardrail reasons; a downgraded one returns the safe
 * rule plus the reasons, so the UI can show "saved as escalate instead"
 * rather than silently changing the rule.
 *
 * Label registration: when `registerLabels` is passed, any
 * semantic/combined label on the accepted rule that is not yet in the
 * labels database is added there, with the rule's description as its
 * definition — so Ember's classification prompt knows the new label
 * next time. The server passes it on save only, never on preview: a
 * preview must not mutate the vocabulary for a rule that is never
 * saved.
 */
export interface RulePreviewOk {
  ok: true;
  rule: Rule;
  downgraded: boolean;
  reasons: string[];
  preview: DiffPreview;
  previewText: string;
}

export interface RulePreviewRejected {
  ok: false;
  reasons: string[];
}

/** Semantic/combined labels carried by a rule (predicate rules have none). */
export function ruleLabels(rule: Rule): string[] {
  if (rule.match.type === "semantic" || rule.match.type === "combined") {
    return rule.match.labels;
  }
  return [];
}

export async function previewProposedRule(
  plainEnglish: string,
  exampleEmails: Email[] | undefined,
  ruleset: Ruleset,
  emails: Email[],
  client: OpenAI,
  registerLabels?: (rule: Rule) => Promise<void> | void,
): Promise<RulePreviewOk | RulePreviewRejected> {
  const parsed = await parseRule(plainEnglish, client, exampleEmails);
  if (!parsed.rule) {
    return { ok: false, reasons: parsed.reasons };
  }
  if (registerLabels) await registerLabels(parsed.rule);
  const preview = previewRuleImpact(parsed.rule, emails, ruleset);
  return {
    ok: true,
    rule: parsed.rule,
    downgraded: parsed.downgraded,
    reasons: parsed.reasons,
    preview,
    previewText: formatPreview(preview),
  };
}
