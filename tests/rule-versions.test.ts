import test from "node:test";
import assert from "node:assert/strict";
import {
  applyRuleEdit,
  availableVersions,
  defaultRuleset,
  recordSnapshot,
  rollbackRule,
} from "../src/rules.js";
import type { Rule } from "../src/types.js";
import type { RuleHistory } from "../src/store.js";

// Per-rule versioning (src/rules/versions.ts): each rule carries its
// own version starting at 1; editing a rule bumps only that rule's
// version; rollback restores old content as a NEW version, never a
// rewrite of history. The ruleset-level version is a file-format
// version only and never changes here.

const v1 = defaultRuleset("email-01");

function editedRecruiter(): Rule {
  const live = v1.rules.find((r) => r.id === "recruiter-summarize-archive")!;
  return {
    ...live,
    plainEnglish: "Recruiter reachouts get summarized and archived — weekends too.",
    description: "Recruiter / cold outreach: summarize, then archive",
  };
}

test("editing a rule bumps only that rule's version; the other 21 are untouched", () => {
  const out = applyRuleEdit(v1, editedRecruiter());
  assert.equal(out.rule.version, 2);
  assert.equal(out.rule.id, "recruiter-summarize-archive");
  assert.equal(out.ruleset.rules.length, 22);
  for (const r of out.ruleset.rules) {
    if (r.id !== "recruiter-summarize-archive") assert.equal(r.version, 1, r.id);
  }
  // The prior version comes back as a snapshot to record in history.
  assert.ok(out.snapshot);
  assert.equal(out.snapshot!.version, 1);
  assert.equal(
    out.snapshot!.plainEnglish,
    "Anything that looks like a recruiter reachout should be summarized, but auto-archived.",
  );
  // The input ruleset was not mutated.
  assert.equal(v1.rules.find((r) => r.id === "recruiter-summarize-archive")!.version, 1);
});

test("editing a rule preserves invariant, enabled, and priority — the editor never exposes them", () => {
  const live = v1.rules.find((r) => r.id === "amount-over-500")!;
  const candidate: Rule = {
    ...live,
    plainEnglish: "Anything over $500 must be escalated — no exceptions.",
  };
  // Simulate a disabled rule being edited: it stays disabled.
  const disabled = { ...live, enabled: false };
  const rs = { ...v1, rules: v1.rules.map((r) => (r.id === live.id ? disabled : r)) };
  const out = applyRuleEdit(rs, candidate);
  assert.equal(out.rule.invariant, true);
  assert.equal(out.rule.enabled, false);
  assert.equal(out.rule.version, 2);
});

test("a new rule starts at v1", () => {
  const fresh: Rule = {
    id: "zebra-watch",
    version: 99, // a candidate's own version is ignored — the server assigns it
    plainEnglish: "Watch for zebra mail.",
    description: "Zebra watch",
    match: { type: "semantic", labels: ["zebra-label"] },
    effect: { intervention: "act", actions: ["label"] },
  };
  const out = applyRuleEdit(v1, fresh);
  assert.equal(out.rule.version, 1);
  assert.equal(out.snapshot, null);
  assert.equal(out.ruleset.rules.length, 23);
});

test("rolling back one rule leaves the other 21 untouched, and the restore is a new version", () => {
  // Edit the recruiter rule (v1 -> v2), snapshot v1 into history.
  const edited = applyRuleEdit(v1, editedRecruiter());
  let history: RuleHistory = {};
  history = recordSnapshot(history, edited.snapshot!);
  assert.deepEqual(availableVersions(history, "recruiter-summarize-archive"), [1]);

  // Roll back to v1: the restored content is v1's text, as v3 (max
  // known version 2 + 1) — history is never rewritten.
  const out = rollbackRule(edited.ruleset, history, "recruiter-summarize-archive", 1);
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.rule.version, 3);
  assert.equal(
    out.rule.plainEnglish,
    "Anything that looks like a recruiter reachout should be summarized, but auto-archived.",
  );
  assert.equal(out.ruleset.rules.length, 22);
  for (const r of out.ruleset.rules) {
    if (r.id !== "recruiter-summarize-archive") assert.equal(r.version, 1, r.id);
  }
  // The live v2 comes back as a snapshot, so the rollback itself can
  // be rolled back.
  assert.ok(out.snapshot);
  assert.equal(out.snapshot!.version, 2);
});

test("rolling back a deleted rule re-adds it as a new version", () => {
  const live = v1.rules.find((r) => r.id === "filter-archive-weekly-brief")!;
  const history: RuleHistory = recordSnapshot({}, live);
  const without = { ...v1, rules: v1.rules.filter((r) => r.id !== live.id) };
  const out = rollbackRule(without, history, "filter-archive-weekly-brief", 1);
  assert.ok(!("error" in out));
  if ("error" in out) return;
  assert.equal(out.rule.version, 2);
  assert.equal(out.rule.id, "filter-archive-weekly-brief");
  assert.equal(out.ruleset.rules.length, 22);
  assert.equal(out.snapshot, null); // there was no live rule to snapshot
});

test("rolling back to a version that was never saved is refused", () => {
  const out = rollbackRule(v1, {}, "recruiter-summarize-archive", 7);
  assert.ok("error" in out);
  if (!("error" in out)) return;
  assert.match(out.error, /no saved version 7/);
  const unknown = rollbackRule(v1, {}, "no-such-rule", 1);
  assert.ok("error" in unknown);
});

test("history keeps the last 10 snapshots per rule", () => {
  let history: RuleHistory = {};
  const base = v1.rules.find((r) => r.id === "recruiter-summarize-archive")!;
  for (let v = 1; v <= 12; v++) {
    history = recordSnapshot(history, { ...base, version: v });
  }
  assert.deepEqual(
    availableVersions(history, "recruiter-summarize-archive"),
    [3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  );
});
