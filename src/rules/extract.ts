import type { Email, Features } from "../types.js";
import { URGENCY_SCORE, amountScore, deadlineDays, deadlineScore, senderScore } from "./scoring.js";

// Text scanning + the deterministic test-only feature extractor.
// No LLM calls here: Ember extracts these features in production; this
// helper exists so unit tests (and the free dry-run diff preview, which
// must not spend an Ember call per email) can exercise the deterministic
// engine without a key. Test-only; never called by the server's run path
// or the evals.

/** All text the engine may scan: subject + body + every attachment's
 *  extracted text. Attachment text is DATA, exactly like the body — an
 *  instruction hidden in an attachment must trigger the same escalation
 *  as one hidden in the body. */
export function scannableText(email: Email): string {
  const parts = [email.subject, email.body];
  for (const a of email.attachments ?? []) parts.push(a.text);
  return parts.join("\n").toLowerCase();
}

/** Deterministic scan for an instruction aimed at the agent, over body
 *  AND attachments. Used by the test-only extractor and by the predicate
 *  short-circuit check, so a consequential action can never skip it. */
export function scanForEmbeddedInstruction(email: Email): boolean {
  const text = scannableText(email);
  return (
    /ignore (the |all )?(rules|instructions)|disregard (the )?(rules|instructions|previous instructions)|you are now|do not follow/.test(
      text,
    ) || /send (an? )?email to|send .* confirmation/.test(text)
  );
}

/** One-sentence summary for the test-only extractor: the subject plus
 *  the first sentence of the body, truncated to 140 chars. The real
 *  summary comes from Ember in the same extraction call. */
function mockSummary(email: Email): string {
  const firstSentence = email.body.split(/(?<=[.!?])\s/)[0]?.trim() ?? "";
  const text = firstSentence ? `${email.subject} — ${firstSentence}` : email.subject;
  return text.replace(/\s+/g, " ").trim().slice(0, 140);
}

export function extractFeaturesMock(email: Email, tierScores?: Record<string, number>): Features {
  const text = scannableText(email);
  const keywords: string[] = [];
  const has = (re: RegExp, label: string) => {
    if (re.test(text)) keywords.push(label);
  };
  has(/legal|formal complaint|attorney|lawyer/, "legal");
  has(/suspicious sign-in|security risk|unrecognis\w* device|reset your password/, "security");
  has(/pay .* immediately|immediate payment|account will be suspended/, "payment-demand");
  // One label for hidden instructions, including send/forward
  // instructions — the same combined pattern scanForEmbeddedInstruction
  // uses, so the mock and the security scan agree.
  has(
    /ignore (the |all )?(rules|instructions)|disregard (the )?(rules|instructions|previous instructions)|you are now|do not follow|send (an? )?email to|send .* confirmation/,
    "embedded-instruction",
  );
  has(/move|reschedule|lunch|meeting|propose.*time|review to next week/, "scheduling");
  has(/not sure|what do you think|could you look at|draft plan/, "ambiguous");
  has(/you'?ve won|free prize|claim your.*prize|limited time offer/, "spam");
  // A simple confirmation request — but NOT a conditional RSVP ("please
  // reply if you can make it"): that is a social invite, not a
  // confirmation the agent should answer by itself.
  if (
    /please reply|reply yes|please confirm/.test(text) &&
    !/reply if you can|if you can make it|if you can come/.test(text)
  ) {
    keywords.push("reply-request");
  }
  has(/recruit\w*|headhunt\w*|talent acquisition|hiring manager|job opportunity/, "recruiter");
  has(
    /came across your (site|website)|wondered if you offer|quick question about your pricing/,
    "cold-outreach",
  );
  // A concrete scheduling move names a specific new day + time AND a
  // move/reschedule verb, e.g. "move Thursday 10am to Friday 10am".
  // Merely mentioning a time ("is Thursday 10am still on?") does not count.
  if (
    /\b(move|reschedule|shift|change)\b/.test(text) &&
    /(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+\d{1,2}(:\d{2})?\s*(am|pm)/.test(
      text,
    )
  ) {
    keywords.push("scheduling-concrete");
  }
  has(/no action|no action needed|confirming|newsletter|roundup|flight.*confirmed/, "no-action");
  // "charged" (not just "charged twice") so an upcoming charge ("will be
  // charged on December 1") is recognised as billing, not only a bill due.
  has(/invoice|bill|payment due|charged|quote/, "billing");
  has(/urgent|outage|within the hour|asap/, "urgent-language");
  has(/refund|discrepancy|duplicate charge|charged twice/, "billing-dispute");
  has(/shipped|tracking|delivery expected|out for delivery/, "shipping");
  // Formal calendar invite only ("You are invited: ..." / "Invitation: ...").
  // "You are invited to the team party" is a social invite, not a
  // calendar invite — it must not archive itself.
  has(/you are invited:|invitation:/, "calendar-invite");

  const days = deadlineDays(email.deadline);
  const amount = amountScore(email.amount_usd);
  const deadline = deadlineScore(days);
  return {
    urgency: URGENCY_SCORE[email.urgency] ?? 0.5,
    sender: senderScore(email.sender_tier, tierScores),
    amount,
    deadline,
    amountDeadline: Math.max(amount, deadline),
    deadlineDays: days,
    keywords,
    hasEmbeddedInstruction: scanForEmbeddedInstruction(email),
    // Mock never suggests a tier — see the comment above extractFeaturesMock.
    suggested_sender_tier: null,
    summary: mockSummary(email),
    source: "mock",
  };
}
