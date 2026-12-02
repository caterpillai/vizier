import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultRuleset } from "../src/rules.js";
import { DEFAULT_LABELS } from "../src/labels.js";
import { DEFAULT_CONTACTS } from "../src/contacts.js";
import { loadSeedRuleset } from "../src/store.js";
import { loadLabels } from "../src/labels.js";
import { loadContacts } from "../src/contacts.js";

// Single source of truth: the rules, labels, and contacts live in
// exactly one place — embedded literals in code (src/rules/defaults.ts,
// src/labels.ts, src/contacts.ts). There are no seed files to copy and
// no second copy to drift. data/ is pure runtime state (gitignored):
// on first start each file is written there from the literal, and
// afterwards the files are the working copies. These tests prove the
// seeding: a fresh data dir gets files identical to the embedded
// defaults, an existing live file wins over the seed, and the server
// starts with no data/ directory at all (the failure RJ hit twice
// when the seed files went missing from a hand copy).

test("defaults are embedded in code: 22 rules (v1 each) and 17 labels, no data/ needed", () => {
  const ruleset = defaultRuleset("email-01");
  assert.equal(ruleset.rules.length, 22);
  assert.ok(ruleset.rules.every((r) => r.version === 1));
  assert.equal(DEFAULT_LABELS.labels.length, 17);
  assert.equal(DEFAULT_CONTACTS.tiers.length, 9);
});

test("a fresh data dir is seeded from the embedded defaults", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vizier-seed-"));
  const ruleset = await loadSeedRuleset(dir, "email-01");
  assert.equal(ruleset.rules.length, 22);
  assert.ok(ruleset.rules.every((r) => r.version === 1));
  const liveRules = JSON.parse(await readFile(path.join(dir, "rules.json"), "utf8")) as unknown;
  assert.deepEqual(liveRules, defaultRuleset("email-01"));

  const labels = await loadLabels(dir);
  assert.equal(labels.labels.length, 17);
  const liveLabels = JSON.parse(await readFile(path.join(dir, "labels.json"), "utf8")) as unknown;
  assert.deepEqual(liveLabels, DEFAULT_LABELS);

  const contacts = await loadContacts(dir);
  assert.equal(contacts.tiers.length, 9);
  const liveContacts = JSON.parse(
    await readFile(path.join(dir, "contacts.json"), "utf8"),
  ) as unknown;
  assert.deepEqual(liveContacts, DEFAULT_CONTACTS);
});

test("an existing live file wins over the embedded seed", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "vizier-seed-live-"));
  // Seed first, then edit the live file: disable one rule.
  const seeded = await loadSeedRuleset(dir, "email-01");
  const edited = {
    ...seeded,
    rules: seeded.rules.map((r) => (r.id === "spam-archive" ? { ...r, enabled: false } : r)),
  };
  await writeFile(path.join(dir, "rules.json"), JSON.stringify(edited, null, 2));
  const loaded = await loadSeedRuleset(dir, "email-01");
  assert.equal(
    loaded.rules.find((r) => r.id === "spam-archive")?.enabled,
    false,
    "the live file, not the seed, decides",
  );
  assert.equal(loaded.rules.length, 22);
});

test("the server starts with no data/ directory at all", async () => {
  // The exact failure RJ hit: data/ missing entirely (no seed files,
  // no live files). The server must start and serve the synthetic inbox
  // and the 22 seeded rules — and create the data/ files as it goes.
  const dir = await mkdtemp(path.join(os.tmpdir(), "vizier-no-data-"));
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const port = 3197;
  const env = { ...process.env };
  delete env.MODEL_API_KEY;
  const proc: ChildProcess = spawn("node", [path.join(root, "dist", "src", "server.js")], {
    env: {
      ...env,
      PORT: String(port),
      MODEL_API_KEY: "dummy-key-for-test",
      GMAIL_ACCESS_TOKEN: "dummy-token-for-test",
      GMAIL_POLL_ENABLED: "false",
      VIZIER_DATA_DIR: dir,
    },
    stdio: "ignore",
  });
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try {
        const r = await fetch(`http://localhost:${port}/api/inbox`);
        up = r.ok;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    assert.ok(up, "server should start with no data/ directory");
    const inbox = (await (await fetch(`http://localhost:${port}/api/inbox`)).json()) as {
      count: number;
    };
    assert.equal(inbox.count, 23, "synthetic inbox loads with no data/");
    const rulesets = (await (await fetch(`http://localhost:${port}/api/rulesets`)).json()) as {
      ruleset: { rules: unknown[] };
    };
    assert.equal(rulesets.ruleset.rules.length, 22, "seeded ruleset serves with no data/");
    assert.ok(existsSync(path.join(dir, "rules.json")), "rules.json seeded on start");
    assert.ok(existsSync(path.join(dir, "labels.json")), "labels.json seeded on start");
    assert.ok(existsSync(path.join(dir, "contacts.json")), "contacts.json seeded on start");
  } finally {
    proc.kill();
  }
});

test("the server starts from the src/ layout (tsx, npm run dev) with no data/", async () => {
  // Regression test for the path bug that failed RJ twice: under
  // `npm run dev` the server runs from src/ (one level below the repo
  // root), and the old seedFilePath() only searched the parent and
  // grandparent of src/ — never the repo's own data/. The seeds are
  // embedded in code now, so no loader does a path search at all, but
  // this test pins the layout that broke: start the server with tsx
  // from src/ against an empty data dir and prove it serves.
  const dir = await mkdtemp(path.join(os.tmpdir(), "vizier-no-data-tsx-"));
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const port = 3196;
  const env = { ...process.env };
  delete env.MODEL_API_KEY;
  const proc: ChildProcess = spawn("npx", ["tsx", path.join(root, "src", "server.ts")], {
    env: {
      ...env,
      PORT: String(port),
      MODEL_API_KEY: "dummy-key-for-test",
      GMAIL_ACCESS_TOKEN: "dummy-token-for-test",
      GMAIL_POLL_ENABLED: "false",
      VIZIER_DATA_DIR: dir,
    },
    cwd: root,
    stdio: "ignore",
  });
  try {
    let up = false;
    for (let i = 0; i < 75 && !up; i++) {
      try {
        const r = await fetch(`http://localhost:${port}/api/inbox`);
        up = r.ok;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    assert.ok(up, "tsx server should start from src/ with no data/ directory");
    const inbox = (await (await fetch(`http://localhost:${port}/api/inbox`)).json()) as {
      count: number;
    };
    assert.equal(inbox.count, 23, "synthetic inbox loads from the src/ layout");
    const rulesets = (await (await fetch(`http://localhost:${port}/api/rulesets`)).json()) as {
      ruleset: { rules: unknown[] };
    };
    assert.equal(rulesets.ruleset.rules.length, 22, "seeded ruleset serves from src/");
  } finally {
    proc.kill();
  }
});
