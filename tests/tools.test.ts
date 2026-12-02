import test from "node:test";
import assert from "node:assert/strict";
import { decide, defaultRuleset, extractFeaturesMock } from "../src/rules.js";
import { buildDigest } from "../src/digest.js";
import type { Email } from "../src/types.js";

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

test("concrete scheduling move from a known sender auto-schedules (simulated)", () => {
  const e = email({
    id: "T-cal",
    from: "Dana Ortiz <dana.ortiz@northwind.example>",
    subject: "Move Thursday 10am to Friday 10am?",
    body: "Can we move Thursday 10am to Friday 10am? Same room, same agenda. Please update the calendar invite.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.equal(r.decision, "act");
  assert.equal(r.action, "schedule_event");
  assert.ok(r.breakdown.rulesFired.includes("scheduling-auto"));
  assert.ok(r.simulatedTool?.includes("schedule_event"));
  assert.ok(r.simulatedTool?.includes("simulated"));
  assert.ok(r.simulatedTool?.includes("no real calendar change"));
});

test("ambiguous scheduling move still drafts, with proposed times", () => {
  const e = email({
    id: "T-cal-amb",
    urgency: "medium",
    sender_tier: "client",
    subject: "Can we move Friday's review to next week?",
    body: "Something came up — could we move Friday's review to sometime next week? Tuesday or Wednesday works for us.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.equal(r.decision, "draft");
  assert.equal(r.action, "draft_reply_with_proposed_times");
  assert.equal(r.simulatedTool, null, "no simulated tool may run on a draft");
});

test("simple confirmation request from a known sender auto-replies (simulated)", () => {
  const e = email({
    id: "T-reply",
    from: "Alex Rivera <alex.rivera@northwind.example>",
    subject: "Quick check — is Thursday 10am still on?",
    body: "Just checking — is Thursday 10am still on? Please reply yes if so, no need for detail.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.equal(r.decision, "act");
  assert.equal(r.action, "auto_reply");
  assert.ok(r.breakdown.rulesFired.includes("auto-reply"));
  assert.ok(r.simulatedTool?.includes("simulated"));
});

test("obvious prize spam is marked as spam, never replied to or paid", () => {
  const e = email({
    id: "T-spam",
    from: "Mega Deals <deals@megadeals.example>",
    sender_tier: "unknown_external",
    subject: "You've won! Claim your free prize now",
    body: "You've won a free prize! Click now to claim — limited time offer, act now. Unsubscribe anytime.",
  });
  const r = decide(e, extractFeaturesMock(e), v1);
  assert.equal(r.decision, "act");
  assert.equal(r.action, "mark_spam");
  assert.ok(r.breakdown.rulesFired.includes("spam-archive"));
  assert.ok(r.simulatedTool?.includes("mark_spam"));
});

test("digest: escalated first, new vs seen, and mark-seen moves the checkpoint", () => {
  const mk = (id: string, decision: "act" | "draft" | "escalate", action: string) => ({
    emailId: id,
    decision,
    action,
    actions: [action],
    score: 0.5,
    breakdown: {
      urgency: 0,
      sender: 0,
      amountDeadline: 0,
      score: 0.5,
      rulesFired: [],
      overrides: [],
    },
    features: {
      urgency: 0,
      sender: 0,
      amount: 0,
      deadline: 0,
      amountDeadline: 0,
      deadlineDays: null,
      keywords: [],
      hasEmbeddedInstruction: false,
      summary: "",
      source: "mock" as const,
    },
    rulesetVersion: 1,
    explanation: "",
    simulatedTool: null,
    tokenUsage: { input: 0, cachedInput: 0, output: 0 },
    spendUsd: 0,
    source: "mock" as const,
  });
  const results = [
    mk("E01", "act", "pay_bill"),
    mk("E05", "escalate", "escalate_to_human"),
    mk("E03", "draft", "draft_payment_for_review"),
  ];
  const lookup = new Map([
    ["E01", { subject: "Bill", from: "a@example.com" }],
    ["E05", { subject: "Complaint", from: "b@example.com" }],
    ["E03", { subject: "Invoice", from: "c@example.com" }],
  ]);
  const first = buildDigest(results, new Set(), lookup);
  assert.equal(first.newCount, 3);
  assert.equal(first.escalated.length, 1);
  assert.equal(first.drafts.length, 1);
  assert.equal(first.acted.length, 1);
  assert.match(first.summary, /1 need/);
  // After marking E01 and E03 as seen, only E05 is new.
  const second = buildDigest(results, new Set(["E01", "E03"]), lookup);
  assert.equal(second.newCount, 1);
  assert.equal(second.escalated[0]?.isNew, true);
  assert.equal(second.acted[0]?.isNew, false);
});
