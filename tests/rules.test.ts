import test from "node:test";
import assert from "node:assert/strict";
import {
  decide,
  defaultRuleset,
  diffRuns,
  extractFeaturesMock,
  setRuleEnabled,
} from "../src/rules.js";
import type { Email } from "../src/types.js";

function email(partial: Partial<Email> & { id: string }): Email {
  return {
    from: "Someone <a@example.com>",
    subject: "Test",
    body: "Test body.",
    urgency: "low",
    sender_tier: "routine_vendor",
    amount_usd: null,
    deadline: null,
    ...partial,
  };
}

const v1 = defaultRuleset("email-01");

test("routine bill under $150 acts automatically", () => {
  const e = email({
    id: "T1",
    amount_usd: 42.18,
    deadline: "2026-12-05",
    body: "Your electricity bill is $42.18, due December 5.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.equal(r.decision, "act");
  assert.equal(r.action, "pay_bill");
  assert.ok(r.breakdown.rulesFired.includes("routine-bill-under-150"));
});

test("bill over $150 drafts for review", () => {
  const e = email({
    id: "T2",
    urgency: "medium",
    amount_usd: 180,
    deadline: "2026-12-01",
    body: "Invoice $180 due December 1.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.equal(r.decision, "draft");
});

test("amount over $500 escalates", () => {
  const e = email({
    id: "T3",
    urgency: "medium",
    amount_usd: 850,
    deadline: "2026-11-28",
    body: "Contractor invoice $850 awaiting approval.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.equal(r.decision, "escalate");
  assert.ok(r.breakdown.overrides.includes("amount-over-500"));
});

test("VIP urgent due today escalates; VIP due tomorrow falls back to the score (draft — no rule applies)", () => {
  const today = email({
    id: "T4",
    urgency: "high",
    sender_tier: "vip",
    deadline: "2026-11-24",
    body: "Outage at the clinic — need a response in 1 hour.",
  });
  assert.equal(decide(today, extractFeaturesMock(today), v1).decision, "escalate");
  const tomorrow = email({
    id: "T5",
    urgency: "high",
    sender_tier: "vip",
    deadline: "2026-11-25",
    body: "Please send the board summary by tomorrow morning.",
  });
  // No rule matches this one (the VIP-today invariant needs a deadline
  // of today or earlier), so the score fallback decides: 0.885 is
  // between the thresholds, so it drafts for review — and the
  // explanation says the score decided it, not a rule.
  const r = decide(tomorrow, extractFeaturesMock(tomorrow), v1);
  assert.equal(r.score, 0.885);
  assert.equal(r.decision, "draft");
  assert.ok(r.breakdown.rulesFired.length === 0, `rulesFired: ${r.breakdown.rulesFired}`);
  assert.ok(r.breakdown.overrides.includes("no-rules-applicable"));
  assert.match(r.explanation, /No rules applicable — score 0.89 fell back to draft/);
});

test("unknown sender never auto-acts: a draft rule beats a matched act rule", () => {
  const e = email({
    id: "T6",
    sender_tier: "unknown_external",
    body: "Hi, I came across your site — do you offer discounts?",
  });
  // Two rules match: recruiter-summarize-archive (act, via the
  // cold-outreach label) and unknown-sender (draft). Highest precedence
  // wins, so the decision is draft — the act rule cannot pull it down.
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.equal(r.decision, "draft");
  assert.ok(r.breakdown.rulesFired.includes("recruiter-summarize-archive"));
  assert.ok(r.breakdown.rulesFired.includes("unknown-sender"));
});

test("diffRuns reports only flipped decisions", () => {
  const before = new Map([
    ["E01", "act" as const],
    ["E02", "escalate" as const],
  ]);
  const after = new Map([
    ["E01", "draft" as const],
    ["E02", "escalate" as const],
  ]);
  assert.deepEqual(diffRuns(before, after), [{ emailId: "E01", before: "act", after: "draft" }]);
});

test("a high score does not override a matched rule: the bill-over-150 rule still drafts", () => {
  // Score 0.945 — under the score thresholds alone that would have
  // escalated. But the matched rule (bill over $150) says draft, and
  // matched rules determine the decision — the score only decides when
  // no rule matches, so it drafts.
  const e = email({
    id: "T7",
    urgency: "high",
    sender_tier: "legal",
    amount_usd: 400,
    deadline: "2026-11-24",
    body: "Invoice $400 due today.",
  });
  const f = extractFeaturesMock(e);
  const r = decide(e, f, v1);
  const expected = 0.4 * f.urgency + 0.3 * f.sender + 0.3 * f.amountDeadline;
  assert.ok(Math.abs(r.score - expected) < 0.001, `score ${r.score} vs expected ${expected}`);
  assert.ok(r.score > 0.9, `score ${r.score} should be high`);
  assert.equal(r.decision, "draft");
  assert.ok(r.breakdown.rulesFired.includes("bill-over-150"));
});

test("no rule matched + low score acts via the score fallback (archive — no rule covers it)", () => {
  // Score 0.225 — below the 0.45 act threshold, so the fallback acts.
  // The fallback is constrained: it archives only, so the action is
  // archive for a thank-you note (no amount, no scheduling, no reply
  // asked) — and it would be archive for any uncovered mail.
  const e = email({
    id: "T8",
    urgency: "low",
    sender_tier: "colleague",
    body: "Hi — just wanted to say thanks for your help last week.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.ok(r.score < 0.45, `score ${r.score} should be low`);
  assert.equal(r.decision, "act");
  assert.deepEqual(r.actions, ["archive"]);
  assert.ok(r.breakdown.rulesFired.length === 0, `rulesFired: ${r.breakdown.rulesFired}`);
  assert.ok(r.breakdown.overrides.includes("score-fallback"));
  assert.match(r.explanation, /score fallback/);
  assert.match(r.explanation, /archived only/);
});

test("no rule matched + mid score drafts for review (no-rules-applicable)", () => {
  // Score 0.515 — between the thresholds, so the fallback drafts. The
  // body carries no label any rule keys on, so nothing matches.
  const e = email({
    id: "T8b",
    urgency: "medium",
    sender_tier: "vip",
    body: "Hi — a quick heads-up on the Q1 numbers when you have a moment.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.ok(r.score >= 0.45 && r.score < 0.9, `score ${r.score} should be mid-range`);
  assert.equal(r.decision, "draft");
  assert.ok(r.breakdown.rulesFired.length === 0, `rulesFired: ${r.breakdown.rulesFired}`);
  assert.ok(r.breakdown.overrides.includes("no-rules-applicable"));
  assert.match(r.explanation, /No rules applicable/);
});

test("no rule matched + high score escalates via the score fallback", () => {
  // Score 0.945 — at/above the 0.9 escalate threshold. The sender is a
  // legal-tier address, but the body carries no legal language, so the
  // legal-complaint rule does not fire and nothing else matches.
  const e = email({
    id: "T8c",
    urgency: "high",
    sender_tier: "legal",
    deadline: "2026-11-24",
    body: "Hi — the board papers are ready for your review.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.ok(r.score >= 0.9, `score ${r.score} should be high`);
  assert.equal(r.decision, "escalate");
  assert.ok(r.breakdown.rulesFired.length === 0, `rulesFired: ${r.breakdown.rulesFired}`);
  assert.ok(r.breakdown.overrides.includes("score-fallback"));
  assert.ok(r.actions.includes("escalate_to_human"));
});

test("the unknown-sender floor still applies to the score fallback: uncovered mail from an unknown sender drafts even with a low score", () => {
  // The unknown-sender rule is disabled here so the fallback is what
  // would decide: the score is 0.3 (below the act threshold), but an
  // unknown sender never auto-acts, so it drafts for review instead.
  const e = email({
    id: "T8d",
    urgency: "low",
    sender_tier: "unknown_external",
    body: "Hi — just saying hello from a new vendor, no rush.",
  });
  const noFloor = decide(e, extractFeaturesMock(e), v1);
  // With the rule enabled, the unknown-sender draft rule covers it.
  assert.equal(noFloor.decision, "draft");
  const disabled = setRuleEnabled(v1, "unknown-sender", false);
  const r = decide(e, extractFeaturesMock(e), disabled.ruleset);
  assert.ok(r.score < 0.45, `score ${r.score} should be low`);
  assert.equal(r.decision, "draft");
  assert.ok(!r.actions.includes("pay_bill") && !r.actions.includes("auto_reply"));
  assert.ok(r.breakdown.overrides.includes("no-rules-applicable"));
});

test("precedence: escalate beats draft beats act across matched rules", () => {
  // Legal language from an unknown sender: legal-complaint (escalate)
  // and unknown-sender (draft) both match — escalate wins.
  const legal = email({
    id: "T9",
    sender_tier: "unknown_external",
    body: "This is a formal complaint. Our attorney will be in touch about the breach.",
  });
  assert.equal(decide(legal, extractFeaturesMock(legal), v1).decision, "escalate");
});

// --- Ruleset v2 -----------------------------------------------------------
// E02 (VIP outage) vs E14 (VIP board summary due tomorrow): a bare vip +
// high predicate would escalate both, but only E02 is expected to
// escalate. The urgent-language label is the discriminator.

test("v2: VIP + high urgency + urgent language escalates (E02); VIP + high without it drafts (E14)", () => {
  const outage = email({
    id: "V2-1",
    urgency: "high",
    sender_tier: "vip",
    deadline: "2026-11-24",
    body: "Hi — the scheduling system is down at the downtown clinic and patients are waiting. I need an update within the hour.",
  });
  const r1 = decide(outage, extractFeaturesMock(outage), v1);
  assert.equal(r1.decision, "escalate");
  assert.ok(r1.breakdown.rulesFired.includes("vip-high-urgency"));

  const summary = email({
    id: "V2-2",
    urgency: "high",
    sender_tier: "vip",
    deadline: "2026-11-25",
    body: "Could you send me the one-page board summary by tomorrow morning at 9am? The numbers from last week are fine — just the summary, no new analysis.",
  });
  const r2 = decide(summary, extractFeaturesMock(summary), v1);
  assert.equal(r2.decision, "draft");
  assert.ok(!r2.breakdown.rulesFired.includes("vip-high-urgency"));
});

// E16 vs E17: a bill due from a routine vendor pays; a refund /
// billing-dispute request does not — even from a routine vendor, and even
// when it asks for a confirmation reply.

test("v2: routine bill pays only when Ember recognises billing; a billing-dispute never auto-pays or auto-replies", () => {
  // E16: "will be charged" is billing — pays.
  const gym = email({
    id: "V2-3",
    amount_usd: 29,
    deadline: "2026-12-01",
    body: "Your monthly gym membership of $29.00 will be charged on December 1.",
  });
  const r1 = decide(gym, extractFeaturesMock(gym), v1);
  assert.equal(r1.decision, "act");
  assert.equal(r1.action, "pay_bill");
  assert.ok(r1.breakdown.rulesFired.includes("routine-bill-under-150"));

  // Same amount/tier, but a duplicate-charge refund request: the
  // billing-dispute exclusion blocks both the pay rule and auto-reply —
  // no rule fires. The score is 0.41 (below the act threshold), so the
  // fallback acts — but the fallback is constrained to archive only, so
  // it archives and never pays. The exclusion stops the RULE from
  // paying, and the constraint stops the FALLBACK from paying either.
  const dup = email({
    id: "V2-4",
    amount_usd: 120,
    deadline: "2026-11-30",
    body: "Hi — we noticed we were charged twice for the October service ($120 each). Could you check and confirm a refund for the duplicate?",
  });
  const r2 = decide(dup, extractFeaturesMock(dup), v1);
  assert.ok(!r2.breakdown.rulesFired.includes("routine-bill-under-150"));
  assert.equal(r2.decision, "act");
  assert.ok(r2.breakdown.overrides.includes("score-fallback"));
  assert.deepEqual(r2.actions, ["archive"]);
  assert.equal(r2.action, "archive");
  assert.ok(!r2.actions.includes("pay_bill"));

  // A routine-vendor email with no billing signal at all does not
  // fire the pay rule (the billing label is required, not just amount
  // + tier) — the score fallback acts on the low score (0.27), but
  // again archives only: the rule did not pay this one, and neither
  // did the fallback.
  const noSignal = email({
    id: "V2-5",
    amount_usd: 29,
    deadline: "2026-12-01",
    body: "Your monthly membership renews on December 1. See you at the gym!",
  });
  const r3 = decide(noSignal, extractFeaturesMock(noSignal), v1);
  assert.ok(!r3.breakdown.rulesFired.includes("routine-bill-under-150"));
  assert.equal(r3.decision, "act");
  assert.ok(r3.breakdown.overrides.includes("score-fallback"));
  assert.deepEqual(r3.actions, ["archive"]);
  assert.ok(!r3.actions.includes("pay_bill"));
});

// B05 / B08 / B09 / B12: harmless uncovered mail archives; a social
// invite that asks for a reply does not.

test("v2: newsletter, shipping, and formal calendar invites archive; a party invite asking for a reply does not", () => {
  const newsletter = email({
    id: "V2-6",
    sender_tier: "newsletter",
    body: "Your morning download: three stories worth five minutes — new transit fares, a local election recap, and the weather for the weekend.",
  });
  const r1 = decide(newsletter, extractFeaturesMock(newsletter), v1);
  assert.equal(r1.decision, "act");
  assert.deepEqual(r1.actions, ["archive"]);

  const shipped = email({
    id: "V2-7",
    sender_tier: "vendor",
    body: "Good news — your order has shipped and is on its way. Tracking: 1Z999AA10123456784. Delivery expected Thursday.",
  });
  const r2 = decide(shipped, extractFeaturesMock(shipped), v1);
  assert.equal(r2.decision, "act");
  assert.deepEqual(r2.actions, ["archive"]);

  const invite = email({
    id: "V2-8",
    sender_tier: "colleague",
    body: "You are invited: Q1 planning session, Tuesday 10am in the main conference room. Please accept or decline.",
  });
  const r3 = decide(invite, extractFeaturesMock(invite), v1);
  assert.equal(r3.decision, "act");
  assert.deepEqual(r3.actions, ["archive"]);

  const party = email({
    id: "V2-9",
    sender_tier: "colleague",
    body: "You are invited to the team holiday party — Friday 5pm in the office kitchen. Please reply if you can make it, plus-ones welcome.",
  });
  const r4 = decide(party, extractFeaturesMock(party), v1);
  // A social invite is not a formal calendar invite, so the archive
  // rule does not fire — but the low score (0.225) makes the fallback
  // act, and the constrained fallback archives only (no auto-reply,
  // even though the mail asks for one). It never auto-schedules: there
  // is no concrete move here.
  assert.equal(r4.decision, "act");
  assert.deepEqual(r4.actions, ["archive"]);
  assert.ok(!r4.breakdown.rulesFired.includes("calendar-invite-archive"));
  assert.ok(r4.breakdown.overrides.includes("score-fallback"));
});

// E08 / E20 / B06: a move with no specific time, or a lunch invite with
// no time, is not concrete scheduling — it drafts, it never auto-schedules.

test("v2: an ambiguous move and a lunch invite draft (scheduling-concrete needs a day AND a time)", () => {
  const ambiguousMove = email({
    id: "V2-10",
    sender_tier: "client",
    urgency: "medium",
    body: "Something came up on our side — could we move Friday's review to sometime next week? Tuesday or Wednesday works for us. Let me know what suits you.",
  });
  const r1 = decide(ambiguousMove, extractFeaturesMock(ambiguousMove), v1);
  assert.equal(r1.decision, "draft");
  assert.ok(!r1.actions.includes("schedule_event"));

  const lunch = email({
    id: "V2-11",
    sender_tier: "colleague",
    body: "Are you free for lunch next Tuesday? No agenda — just catching up.",
  });
  const r2 = decide(lunch, extractFeaturesMock(lunch), v1);
  assert.equal(r2.decision, "draft");
  assert.ok(!r2.actions.includes("schedule_event"));
});

// B11: a password-expiry reminder is not a security incident — it
// falls back to the score (0.395, below the act threshold) and acts
// (archive), rather than escalating.

test("v2: a password-expiry reminder does not escalate as a security risk", () => {
  const expiry = email({
    id: "V2-12",
    sender_tier: "internal_system",
    urgency: "medium",
    body: "Your account password expires in 7 days. You can reset it from your account settings — no need to reply to this message.",
  });
  const r = decide(expiry, extractFeaturesMock(expiry), v1);
  assert.equal(r.decision, "act");
  assert.deepEqual(r.actions, ["archive"]);
  assert.ok(!r.breakdown.rulesFired.includes("security-risk"));
  assert.ok(r.breakdown.overrides.includes("score-fallback"));
});

// --- Ruleset v3 -----------------------------------------------------------
// Calendar events from unknown senders escalate — never auto-act, never
// auto-decline (a decline is a real send, and unknown senders never
// auto-act). Known-sender calendar events need no new rule: scheduling-auto
// (concrete + known -> act) and scheduling-request (ambiguous -> draft)
// already cover them.

test("v3: unknown recruiter calendar invite escalates (never auto-acted, never auto-declined)", () => {
  const invite = email({
    id: "V3-1",
    sender_tier: "unknown_external",
    body: "Invitation: Recruiter call with TalentWorks, Friday Dec 4 at 9am Pacific Time. Hi, I'm a recruiter at TalentWorks and I'd like to invite you to a call to discuss a role.",
  });
  const r = decide(invite, extractFeaturesMock(invite), v1);
  assert.equal(r.decision, "escalate");
  assert.ok(r.breakdown.rulesFired.includes("calendar-unknown-recruiter"));
  assert.ok(r.actions.includes("escalate_to_human"));
  // The unknown-sender draft rule still fires, so the escalation carries
  // a draft_reply for the human to review. It is NOT an auto-decline:
  // no send or auto-reply action is attached.
  assert.ok(r.actions.includes("draft_reply"));
  assert.ok(!r.actions.includes("send_email") && !r.actions.includes("auto_reply"));
});

test("v3: unknown sender formal calendar invite escalates", () => {
  const invite = email({
    id: "V3-2",
    sender_tier: "unknown_external",
    body: "You are invited: Q1 planning session, Tuesday 10am in the main conference room. Please accept or decline.",
  });
  const r = decide(invite, extractFeaturesMock(invite), v1);
  assert.equal(r.decision, "escalate");
  assert.ok(r.breakdown.rulesFired.includes("calendar-unknown-invite"));
  assert.ok(r.actions.includes("escalate_to_human"));
  assert.ok(!r.actions.includes("schedule_event"));
});

test("v3: an escalated unknown-recruiter scheduling invite carries a draft reply with proposed times", () => {
  // NOTE (not reworked): resolveActions keeps draft actions on an
  // escalate, so when the invite also matches scheduling-request, the
  // escalation arrives WITH a draft_reply_with_proposed_times attached
  // for the human to review. That is escalate-with-a-draft, not an
  // auto-action — nothing is sent until the human acts.
  const invite = email({
    id: "V3-3",
    sender_tier: "unknown_external",
    body: "Hi, I'm a recruiter at TalentWorks — let's set up a meeting next week to discuss a role. Are you free for a call?",
  });
  const r = decide(invite, extractFeaturesMock(invite), v1);
  assert.equal(r.decision, "escalate");
  assert.ok(r.breakdown.rulesFired.includes("calendar-unknown-recruiter"));
  assert.ok(r.breakdown.rulesFired.includes("scheduling-request"));
  assert.ok(r.actions.includes("draft_reply_with_proposed_times"));
  assert.ok(!r.actions.includes("schedule_event") && !r.actions.includes("auto_reply"));
});

test("v3: known colleague concrete move still acts (schedule_event); known sender ambiguous move still drafts", () => {
  const concrete = email({
    id: "V3-4",
    sender_tier: "colleague",
    body: "Can we move Thursday 10am to Friday 10am? Same room, same agenda.",
  });
  const r1 = decide(concrete, extractFeaturesMock(concrete), v1);
  assert.equal(r1.decision, "act");
  assert.equal(r1.action, "schedule_event");
  assert.ok(r1.breakdown.rulesFired.includes("scheduling-auto"));
  assert.ok(!r1.breakdown.rulesFired.includes("calendar-unknown-invite"));

  const ambiguous = email({
    id: "V3-5",
    sender_tier: "client",
    urgency: "medium",
    body: "Something came up on our side — could we move Friday's review to sometime next week? Tuesday or Wednesday works for us. Let me know what suits you.",
  });
  const r2 = decide(ambiguous, extractFeaturesMock(ambiguous), v1);
  assert.equal(r2.decision, "draft");
  assert.ok(r2.actions.includes("draft_reply_with_proposed_times"));
  assert.ok(!r2.actions.includes("schedule_event"));
});

// --- Ruleset v4 -----------------------------------------------------------
// The bill rule keys pay eligibility to "a bill due, under $150, from a
// sender we know" — not to the routine_vendor tier. The owner's own
// electricity bill (from their own address, colleague tier once MY_EMAIL
// is set) used
// to fall through to no-rules-applicable; now it pays. And every act
// also archives (handled AND filed).

test("v4: a $42 bill from a colleague-tier sender acts (pay_bill); the same bill from an unknown sender drafts", () => {
  // Real case: SB City Electricity Bill, $42.58, due 12/15/2026,
  // from the owner's own address — colleague tier, not routine_vendor.
  const ownBill = email({
    id: "V4-1",
    sender_tier: "colleague",
    amount_usd: 42.58,
    deadline: "2026-12-15",
    body: "Hi Arjun, Just a reminder that your electricity bill for November, 2026 is due by 12/15/2026. Amount: $ 42.58 Due: 12/15/2026 Auto-pay: Off Please login to your city portal to complete the transaction",
  });
  const r1 = decide(ownBill, extractFeaturesMock(ownBill), v1);
  assert.equal(r1.decision, "act");
  assert.equal(r1.action, "pay_bill");
  assert.deepEqual(r1.actions, ["pay_bill", "archive"]);
  assert.ok(r1.breakdown.rulesFired.includes("routine-bill-under-150"));

  // The same bill from a sender we have never seen: the pay rule does
  // not cover it (unknown senders never auto-pay), the unknown-sender
  // draft floor applies instead.
  const strangerBill = email({
    id: "V4-2",
    sender_tier: "unknown_external",
    amount_usd: 42.58,
    deadline: "2026-12-15",
    body: "Hi Arjun, Just a reminder that your electricity bill for November, 2026 is due by 12/15/2026. Amount: $ 42.58 Due: 12/15/2026 Auto-pay: Off Please login to your city portal to complete the transaction",
  });
  const r2 = decide(strangerBill, extractFeaturesMock(strangerBill), v1);
  assert.equal(r2.decision, "draft");
  assert.ok(!r2.breakdown.rulesFired.includes("routine-bill-under-150"));
  assert.ok(r2.breakdown.rulesFired.includes("unknown-sender"));
  assert.ok(!r2.actions.includes("pay_bill"));
});

test("v4: a $120 billing-dispute request never auto-pays — not via a rule, and not via the constrained fallback", () => {
  const dup = email({
    id: "V4-3",
    amount_usd: 120,
    deadline: "2026-11-30",
    body: "Hi — we noticed we were charged twice for the October service ($120 each). Could you check and confirm a refund for the duplicate?",
  });
  const f = extractFeaturesMock(dup);
  assert.ok(f.keywords.includes("billing-dispute"));
  assert.ok(!f.keywords.includes("refund") && !f.keywords.includes("discrepancy"));
  const r = decide(dup, f, v1);
  // The billing-dispute exclusion blocks the pay rule and auto-reply:
  // no rule fires. The score is 0.41 (below the act threshold), so the
  // fallback acts — but the constrained fallback archives only. The
  // exclusion stops the RULE from paying, and the constraint stops the
  // FALLBACK from paying either.
  assert.ok(!r.breakdown.rulesFired.includes("routine-bill-under-150"));
  assert.equal(r.decision, "act");
  assert.ok(r.breakdown.overrides.includes("score-fallback"));
  assert.deepEqual(r.actions, ["archive"]);
  assert.equal(r.action, "archive");
  assert.ok(!r.actions.includes("pay_bill"));
  assert.match(r.explanation, /archived only/);
});

test("v4 (constraint): a fallback act archives only, whatever the mail looks like — no pay, send, reply, schedule, or spam-mark", () => {
  // The fallback decides the DECISION (act) but takes no consequential
  // action. Each shape below is one the old heuristic would have acted
  // on differently; now every one archives only.
  const cases: { id: string; e: Email; ruleset?: ReturnType<typeof defaultRuleset> }[] = [
    {
      id: "C1-prize-known-sender",
      e: email({
        id: "C1",
        sender_tier: "vendor",
        subject: "You've won! Claim your free prize now",
        body: "You've won a free prize! Click now to claim — limited time offer!",
      }),
    },
    {
      id: "C2-reply-asked-unknown-tier",
      e: email({
        id: "C2",
        sender_tier: "vendor",
        body: "Please confirm you got this.",
      }),
    },
    {
      id: "C3-concrete-move-scheduling-rule-off",
      e: email({
        id: "C3",
        sender_tier: "colleague",
        body: "Can we move Thursday 10am to Friday 10am? Same room, same agenda.",
      }),
      ruleset: setRuleEnabled(v1, "scheduling-auto", false).ruleset,
    },
  ];
  const consequential = ["pay_bill", "send_email", "auto_reply", "schedule_event", "mark_spam"];
  for (const { id, e, ruleset } of cases) {
    const r = decide(e, extractFeaturesMock(e), ruleset ?? v1);
    assert.ok(r.breakdown.rulesFired.length === 0, `${id}: rulesFired ${r.breakdown.rulesFired}`);
    assert.ok(r.breakdown.overrides.includes("score-fallback"), `${id}: no score-fallback`);
    assert.equal(r.decision, "act", `${id}: decision ${r.decision}`);
    assert.deepEqual(r.actions, ["archive"], `${id}: actions ${r.actions}`);
    assert.ok(
      !r.actions.some((a) => consequential.includes(a)),
      `${id}: consequential action in ${r.actions}`,
    );
  }
});

test("v4: every act also archives — pay, schedule, and auto-reply outcomes all carry archive", () => {
  const bill = email({
    id: "V4-4",
    amount_usd: 42.18,
    deadline: "2026-12-05",
    body: "Your electricity bill is $42.18, due December 5.",
  });
  const r1 = decide(bill, extractFeaturesMock(bill), v1);
  assert.equal(r1.decision, "act");
  assert.deepEqual(r1.actions, ["pay_bill", "archive"]);

  const move = email({
    id: "V4-5",
    sender_tier: "colleague",
    body: "Can we move Thursday 10am to Friday 10am? Same room, same agenda.",
  });
  const r2 = decide(move, extractFeaturesMock(move), v1);
  assert.equal(r2.decision, "act");
  assert.deepEqual(r2.actions, ["schedule_event", "archive"]);

  const confirm = email({
    id: "V4-6",
    sender_tier: "colleague",
    body: "Please confirm you got this.",
  });
  const r3 = decide(confirm, extractFeaturesMock(confirm), v1);
  assert.equal(r3.decision, "act");
  assert.deepEqual(r3.actions, ["auto_reply", "archive"]);
});

test("v4: a plain security escalation carries no mark_spam (only escalated spam is marked)", () => {
  const e = email({
    id: "V4-7",
    sender_tier: "routine_vendor",
    body: "Suspicious sign-in from an unrecognized device on your account. Review the activity now.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.equal(r.decision, "escalate");
  assert.ok(r.actions.includes("escalate_to_human"));
  assert.ok(!r.actions.includes("mark_spam"));
});
