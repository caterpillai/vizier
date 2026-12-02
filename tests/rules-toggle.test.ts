import test from "node:test";
import assert from "node:assert/strict";
import {
  decide,
  defaultRuleset,
  extractFeaturesMock,
  labelVocabulary,
  predicateShortCircuit,
  removeRule,
  setRuleEnabled,
} from "../src/rules.js";
import type { Email, Rule, Ruleset } from "../src/types.js";

const v1 = defaultRuleset("email-01");

function email(partial: Partial<Email> & { id: string }): Email {
  return {
    from: "Someone <a@example.com>",
    subject: "Test",
    body: "Test body.",
    urgency: "low",
    sender_tier: "colleague",
    amount_usd: null,
    deadline: null,
    ...partial,
  };
}

function recruiterEmail(): Email {
  // A recruiter reachout from a KNOWN sender (colleague): the unknown-
  // sender draft floor ("unknown sender never auto-acts") correctly keeps
  // a stranger's recruiter mail at draft, so the summarize+archive rule
  // only fires once the sender is known.
  return email({
    id: "R1",
    from: "Alex Rivera <alex@northwind.example>",
    subject: "Senior engineering role — are you open to a chat?",
    body: "Hi — I'm recruiting for a senior engineering role and would love to chat.",
    sender_tier: "colleague",
  });
}

test("disabling the recruiter rule stops summarize+archive (the mail falls back to the score — act, archive)", () => {
  const before = decide(recruiterEmail(), extractFeaturesMock(recruiterEmail()), v1);
  assert.equal(before.decision, "act");
  assert.deepEqual(before.actions, ["summarize", "archive"]);

  const out = setRuleEnabled(v1, "recruiter-summarize-archive", false);
  assert.equal(out.error, undefined);
  // No rule matches this mail once the recruiter rule is off, so the
  // score fallback decides: 0.225 is below the act threshold, so it
  // acts — but the constrained fallback archives only. It is NOT
  // summarized, and no rule fired.
  const after = decide(recruiterEmail(), extractFeaturesMock(recruiterEmail()), out.ruleset);
  assert.equal(after.decision, "act");
  assert.deepEqual(after.actions, ["archive"]);
  assert.ok(after.breakdown.overrides.includes("score-fallback"));
  assert.ok(!after.breakdown.rulesFired.includes("recruiter-summarize-archive"));

  // Re-enabling restores the behaviour — and the original ruleset was not mutated.
  const reEnabled = setRuleEnabled(out.ruleset, "recruiter-summarize-archive", true);
  assert.equal(
    decide(recruiterEmail(), extractFeaturesMock(recruiterEmail()), reEnabled.ruleset).decision,
    "act",
  );
  assert.equal(v1.rules.find((r) => r.id === "recruiter-summarize-archive")!.enabled, undefined);
  // Toggling is lifecycle, not a content edit: it does not bump the
  // rule's version.
  assert.equal(
    reEnabled.ruleset.rules.find((r) => r.id === "recruiter-summarize-archive")!.version,
    1,
  );
});

test("disabling an invariant rule is refused", () => {
  const out = setRuleEnabled(v1, "amount-over-500", false);
  assert.match(out.error ?? "", /invariant/);
  assert.equal(out.ruleset, v1);
  // …and the hard override still fires even if the rule were disabled:
  // the invariant is enforced in code, not just in the ruleset.
  const big = email({ id: "B1", amount_usd: 600, sender_tier: "routine_vendor" });
  assert.equal(decide(big, extractFeaturesMock(big), v1).decision, "escalate");
});

test("disabling a rule removes its labels from the extraction vocabulary", () => {
  const custom: Rule = {
    id: "zebra-watch",
    version: 1,
    plainEnglish: "Watch for zebra mail.",
    description: "Zebra watch",
    match: { type: "semantic", labels: ["zebra-label"] },
    effect: { intervention: "act", actions: ["label"] },
  };
  const rs: Ruleset = { ...v1, rules: [...v1.rules, custom] };
  assert.ok(labelVocabulary(rs).includes("zebra-label"));
  const disabled = setRuleEnabled(rs, "zebra-watch", false);
  assert.ok(!labelVocabulary(disabled.ruleset).includes("zebra-label"));
});

test("predicate short-circuit respects disabled rules", () => {
  // Tier "vendor" (not "newsletter") so the from-domain filter is the
  // only firing predicate rule: the newsletter-tier rule would also
  // fire for a newsletter-tier sender and mask the filter being off.
  const brief = email({
    id: "N1",
    from: "Weekly Brief <news@weeklybrief.example>",
    subject: "Weekly roundup",
    body: "Your weekly roundup — no action needed.",
    sender_tier: "vendor",
  });
  assert.ok(predicateShortCircuit(brief, v1));
  const disabled = setRuleEnabled(v1, "filter-archive-weekly-brief", false);
  assert.equal(predicateShortCircuit(brief, disabled.ruleset), null);
});

test("disabling spam-archive stops auto-mark-spam (unknown-sender draft floor applies instead)", () => {
  const spam = email({
    id: "S1",
    from: "Mega Deals <deals@megadeals.example>",
    subject: "You've won a free prize!",
    body: "Claim your free prize now — limited time offer!",
    sender_tier: "unknown_external",
  });
  // v4: an acted-on email is also archived — mark_spam now carries archive.
  assert.deepEqual(decide(spam, extractFeaturesMock(spam), v1).actions, ["mark_spam", "archive"]);
  const disabled = setRuleEnabled(v1, "spam-archive", false);
  assert.equal(decide(spam, extractFeaturesMock(spam), disabled.ruleset).decision, "draft");
});

test("deleting a rule removes it; deleting an invariant or unknown rule is refused", () => {
  const out = removeRule(v1, "filter-archive-weekly-brief");
  assert.equal(out.error, undefined);
  assert.equal(
    out.ruleset.rules.some((r) => r.id === "filter-archive-weekly-brief"),
    false,
  );
  assert.equal(
    v1.rules.some((r) => r.id === "filter-archive-weekly-brief"),
    true,
  ); // not mutated

  assert.match(removeRule(v1, "amount-over-500").error ?? "", /invariant/);
  assert.match(removeRule(v1, "no-such-rule").error ?? "", /no rule/);
});
