import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_LABELS,
  ensureLabels,
  labelDefinitions,
  loadLabels,
  saveLabels,
  toKebabLabel,
} from "../src/labels.js";
import { labelVocabulary } from "../src/rules.js";
import { defaultRuleset } from "../src/rules.js";

test("labels: seed has the 17 base labels, each with a definition", () => {
  assert.equal(DEFAULT_LABELS.labels.length, 17);
  for (const l of DEFAULT_LABELS.labels) {
    assert.ok(l.id.length > 0);
    assert.ok(l.description.length > 0, `${l.id} needs a definition`);
  }
  assert.ok(labelDefinitions(DEFAULT_LABELS).some((d) => d.startsWith("recruiter: ")));
});

test("labels: loadLabels seeds labels.json from the embedded defaults", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vizier-labels-"));
  const loaded = await loadLabels(dir);
  assert.equal(loaded.labels.length, 17);
  assert.deepEqual(loaded, DEFAULT_LABELS);
  // The live file was seeded from the embedded literal.
  const again = await loadLabels(dir);
  assert.equal(again.labels.length, 17);
});

test("labels: loadLabels returns the embedded defaults for an empty dir", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vizier-labels-empty-"));
  const loaded = await loadLabels(dir);
  assert.deepEqual(loaded, DEFAULT_LABELS);
  // …and the file was created, so the next load reads it.
  const onDisk = JSON.parse(await readFile(path.join(dir, "labels.json"), "utf8")) as unknown;
  assert.deepEqual(onDisk, DEFAULT_LABELS);
});

test("labels: ensureLabels adds missing ids only, and save/load round-trips", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vizier-labels-save-"));
  const updated = ensureLabels(DEFAULT_LABELS, ["recruiter", "brand-new-label"], "A new rule");
  assert.equal(updated.labels.length, 18);
  assert.equal(updated.labels.find((l) => l.id === "brand-new-label")?.description, "A new rule");
  // The existing label's definition is untouched.
  assert.equal(
    updated.labels.find((l) => l.id === "recruiter")?.description,
    DEFAULT_LABELS.labels.find((l) => l.id === "recruiter")?.description,
  );
  await saveLabels(dir, updated);
  const loaded = await loadLabels(dir);
  assert.equal(loaded?.labels.length, 18);
});

test("labels: toKebabLabel normalises Ember-style ids to kebab-case", () => {
  assert.equal(toKebabLabel("payment_request"), "payment-request");
  assert.equal(toKebabLabel("first_time_sender"), "first-time-sender");
  assert.equal(toKebabLabel("first-time sender"), "first-time-sender");
  assert.equal(toKebabLabel("never paid before"), "never-paid-before");
  assert.equal(toKebabLabel("paymentRequest"), "payment-request");
  assert.equal(toKebabLabel("  Billing  "), "billing");
  assert.equal(toKebabLabel("!!!"), "");
  assert.equal(toKebabLabel("recruiter"), "recruiter");
});

test("labels: ensureLabels registers the kebab form, dedupes, and skips empties", () => {
  const updated = ensureLabels(
    DEFAULT_LABELS,
    ["payment_request", "first-time sender", "recruiter", "!!!", "payment-request"],
    "A new rule",
  );
  const ids = updated.labels.map((l) => l.id);
  assert.ok(ids.includes("payment-request"));
  assert.ok(ids.includes("first-time-sender"));
  assert.equal(
    ids.filter((id) => id === "payment-request").length,
    1,
    "snake and kebab spellings collapse to one entry",
  );
  assert.ok(!ids.includes("") && !ids.includes("!!!"));
  assert.equal(updated.labels.length, DEFAULT_LABELS.labels.length + 2);
});

test("labels: labelVocabulary uses the labels database when passed, BASE_LABELS otherwise", () => {
  const ruleset = defaultRuleset("email-01");
  const fromDb = labelVocabulary(ruleset, {
    version: 1,
    labels: [{ id: "custom-label", description: "Custom." }],
  });
  assert.ok(fromDb.includes("custom-label"));
  // Base labels come from the database, not BASE_LABELS: a base label no
  // rule uses (payment-demand — it is only checked by the engine's
  // invariants, never a rule's match labels) is absent. (Labels the
  // ruleset's own rules carry, e.g. recruiter, are still added on top.)
  assert.ok(!fromDb.includes("payment-demand"));
  const fallback = labelVocabulary(ruleset);
  assert.ok(fallback.includes("recruiter"));
});
