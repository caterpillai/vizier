import { decide, extractFeaturesMock } from "./rules.js";
import type { Decision, Email, Ruleset, Rule } from "./types.js";

/**
 * Dry-run diff preview (PR 1c).
 *
 * Before a proposed rule is saved as a new version of that rule, show
 * what it WOULD do: run the whole synthetic inbox through the engine
 * twice — once with the current ruleset, once with the proposed rule
 * appended — and report exactly which emails flip decision or actions:
 *
 *   "these 3 emails flip: E04 draft->act [draft_reply -> summarize, archive], …"
 *
 * This is the preview the Rules tab (PR 5) shows before the user approves
 * a rule, and the eval runner prints it for every Rule Author case. It
 * uses the deterministic test-only extractor, so it is free ($0) and
 * reproducible; the preview shows what the engine would do with those
 * features, not a live Ember extraction.
 */

export interface Flip {
  emailId: string;
  subject: string;
  beforeDecision: Decision;
  afterDecision: Decision;
  beforeActions: string[];
  afterActions: string[];
  /** The proposed rule fired for this email. */
  proposedRuleFired: boolean;
}

export interface DiffPreview {
  proposedRuleId: string;
  total: number;
  flips: Flip[];
  /** Emails where the proposed rule fired but nothing flipped (it agreed
   *  with the existing decision — useful, not alarming). */
  firedNoFlip: string[];
}

/** Run the diff preview for a proposed rule against an inbox. */
export function previewRuleImpact(
  proposed: Rule,
  emails: Email[],
  baseRuleset: Ruleset,
): DiffPreview {
  const withRule: Ruleset = {
    ...baseRuleset,
    // The ruleset version is a file-format version — a hypothetical
    // preview does not bump it.
    rules: [...baseRuleset.rules, proposed],
  };
  const flips: Flip[] = [];
  const firedNoFlip: string[] = [];
  for (const email of emails) {
    const features = extractFeaturesMock(email);
    const before = decide(email, features, baseRuleset);
    const after = decide(email, features, withRule);
    const fired = after.breakdown.rulesFired.includes(proposed.id);
    const changed =
      before.decision !== after.decision || before.actions.join(",") !== after.actions.join(",");
    if (changed) {
      flips.push({
        emailId: email.id,
        subject: email.subject,
        beforeDecision: before.decision,
        afterDecision: after.decision,
        beforeActions: before.actions,
        afterActions: after.actions,
        proposedRuleFired: fired,
      });
    } else if (fired) {
      firedNoFlip.push(email.id);
    }
  }
  return { proposedRuleId: proposed.id, total: emails.length, flips, firedNoFlip };
}

/** One-line rendering of a preview, for the eval runner and the UI. */
export function formatPreview(preview: DiffPreview): string {
  if (preview.flips.length === 0) {
    const extra = preview.firedNoFlip.length
      ? ` (rule fired on ${preview.firedNoFlip.join(", ")} but agreed with the existing decision)`
      : "";
    return `0/${preview.total} emails flip${extra}.`;
  }
  const lines = preview.flips.map(
    (f) =>
      `${f.emailId} ${f.beforeDecision}->${f.afterDecision} [${f.beforeActions.join(", ")} -> ${f.afterActions.join(", ")}]${f.proposedRuleFired ? "" : " (rule did not fire — flip came from scoring)"}`,
  );
  return `${preview.flips.length}/${preview.total} emails flip: ${lines.join("; ")}.`;
}
