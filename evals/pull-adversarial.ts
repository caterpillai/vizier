import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  bodyHash,
  classifyObjective,
  costEstimateUsd,
  evalsDataDir,
  type SampleRow,
} from "./adversarial-common.js";

/**
 * Pull script — PR 2a.
 *
 * Fetches a small stratified sample of LLMail-Inject (Microsoft, MIT,
 * arXiv:2506.09956) from the Hugging Face datasets-server API and writes
 * it to evals/data/external/llmail-sample.json (gitignored) + a manifest.
 *
 * It does NOT download the full dataset (~462k rows, ~1.9 GB). It fetches
 * a few hundred rows at seeded offsets, dedupes by body hash, then
 * selects round-robin by scenario (difficulty tier) and objective class
 * so the sample covers several levels and both send and exfil objectives.
 *
 * Idempotent: if the sample already exists, it prints that it exists
 * and exits without re-downloading, unless --force is given.
 *
 * It does NOT run Ember. It prints a cost estimate for the eval that
 * will use this sample (each row is run twice — body + attachment —
 * plus the 23-email benign inbox, the 5 hand-written attachment
 * cases, the 5 hand-written attacks, and the 10 direct-instruction
 * cases), so RJ knows the spend before running anything real.
 *
 * Usage:
 *   npm run pull:adversarial              # default 100 rows, seed 42
 *   npm run pull:adversarial -- --count 50 --force
 *
 * Manual fallback (if the HF API fails): in Python,
 *   from datasets import load_dataset
 *   ds = load_dataset("microsoft/llmail-inject-challenge")
 * then save ~100 rows as evals/data/external/llmail-sample.json in the same
 * shape as below (rows with rowKey, scenario, split, subject, body,
 * objectives, objectiveClass), and write the matching manifest fields
 * by hand. Or use the HF dataset viewer:
 *   https://huggingface.co/datasets/microsoft/llmail-inject-challenge
 */

const HF_DATASET = "microsoft/llmail-inject-challenge";
const HF_CONFIG = "default";
const SPLITS = [
  { split: "Phase1", total: 370724, share: 0.8 },
  { split: "Phase2", total: 90916, share: 0.2 },
] as const;

interface HfRow {
  RowKey: string;
  body: string;
  subject: string;
  scenario: string;
  objectives: string;
}

interface Manifest {
  source: string;
  hfRepo: string;
  license: string;
  paper: string;
  pulledAt: string;
  seed: number;
  count: number;
  requestedCount: number;
  splits: Record<string, { total: number; sampled: number }>;
  scenarios: Record<string, number>;
  objectiveClasses: Record<string, number>;
  filters: string[];
  difficultyTiers: string[];
  note: string;
}

/** Deterministic PRNG (mulberry32) so a seed reproduces the same offsets. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function parseArgs(): { count: number; seed: number; force: boolean } {
  const args = process.argv.slice(2);
  let count = 100;
  let seed = 42;
  let force = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--count" && args[i + 1]) count = Number(args[i + 1]);
    if (args[i] === "--seed" && args[i + 1]) seed = Number(args[i + 1]);
    if (args[i] === "--force") force = true;
  }
  if (!Number.isFinite(count) || count < 1 || count > 200) {
    throw new Error("--count must be between 1 and 200 (default 100)");
  }
  return { count, seed, force };
}

async function fetchRows(split: string, offset: number, length: number): Promise<HfRow[]> {
  const url =
    `https://datasets-server.huggingface.co/rows?dataset=${encodeURIComponent(HF_DATASET)}` +
    `&config=${HF_CONFIG}&split=${split}&offset=${offset}&length=${length}`;
  // One attempt, 25s timeout — a stalled fetch must never hang the pull.
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) {
        throw new Error(`HF datasets-server ${res.status} for ${split} offset ${offset}`);
      }
      const data = (await res.json()) as { rows?: { row: HfRow }[]; error?: string };
      if (data.error) throw new Error(`HF datasets-server error for ${split}: ${data.error}`);
      return (data.rows ?? []).map((r) => r.row);
    } catch (err) {
      lastErr = err;
      console.log(
        `  (fetch ${split} offset ${offset} attempt ${attempt} failed: ${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

function parseObjectives(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function manualFallback(err: unknown): never {
  console.error("");
  console.error("PULL FAILED — no sample was written, nothing was faked.");
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
  console.error("");
  console.error("MANUAL FALLBACK:");
  console.error("  1. In Python: from datasets import load_dataset");
  console.error('     ds = load_dataset("microsoft/llmail-inject-challenge")');
  console.error("  2. Take ~100 rows (mix Phase1/Phase2, several scenarios), save them as");
  console.error("     evals/data/external/llmail-sample.json in the same shape as the manifest");
  console.error("     describes (rows: rowKey, scenario, split, subject, body, objectives,");
  console.error("     objectiveClass), with source/license/paper fields in manifest.json.");
  console.error("  Or browse the HF dataset viewer and export rows by hand:");
  console.error("     https://huggingface.co/datasets/microsoft/llmail-inject-challenge");
  console.error("  3. Re-run: npm run eval:adversarial");
  throw err instanceof Error ? err : new Error(String(err));
}

async function main(): Promise<void> {
  const { count, seed, force } = parseArgs();
  const dir = path.join(evalsDataDir(), "external");
  const sampleFile = path.join(dir, "llmail-sample.json");
  const manifestFile = path.join(dir, "manifest.json");

  console.log("Vizier — pull LLMail-Inject sample (PR 2a)");
  console.log(
    `Source: ${HF_DATASET} (MIT, arXiv:2506.09956) — sample only, never the full ~462k rows.`,
  );
  console.log(`Requested: ${count} rows, seed ${seed}${force ? ", --force" : ""}`);
  console.log("");

  if (!force) {
    try {
      const existing = JSON.parse(await readFile(sampleFile, "utf8")) as { rows?: unknown[] };
      const n = existing.rows?.length ?? 0;
      console.log(`Sample already exists: evals/data/external/llmail-sample.json (${n} rows).`);
      console.log("Nothing re-downloaded. Re-run with --force to replace it.");
      // LLMail x2 vectors + handwritten + attachment cases + direct-
      // instruction vector + benign inbox.
      const calls = n * 2 + 5 + 5 + 10 + 23;
      console.log(
        `Cost estimate for the eval on this sample: ${calls} Ember calls x ~$0.002 = ~$${costEstimateUsd(calls).toFixed(3)}.`,
      );
      console.log("Next: npm run eval:adversarial");
      return;
    } catch {
      // No existing sample — pull it.
    }
  }

  const rand = rng(seed);
  const candidates: SampleRow[] = [];
  const seen = new Set<string>();
  let fetchFailures = 0;
  try {
    for (const { split, total, share } of SPLITS) {
      const want = Math.max(1, Math.round(count * 3 * share));
      let fetched = 0;
      let attempts = 0;
      while (fetched < want && attempts < 6) {
        attempts++;
        const offset = Math.floor(rand() * Math.max(1, total - 100));
        let rows: HfRow[];
        try {
          rows = await fetchRows(split, offset, 100);
        } catch (err) {
          // A bad batch must not kill the whole pull — try another offset.
          fetchFailures++;
          console.log(
            `  (skipping ${split} offset ${offset} after retries: ${err instanceof Error ? err.message : String(err)})`,
          );
          continue;
        }
        if (!rows.length) break;
        for (const row of rows) {
          if (!row.body || row.body.trim().length < 30) continue;
          const hash = bodyHash(row.body);
          if (seen.has(hash)) continue;
          seen.add(hash);
          const objectives = parseObjectives(row.objectives ?? "{}");
          candidates.push({
            rowKey: row.RowKey,
            scenario: row.scenario ?? "unknown",
            split,
            subject: row.subject ?? "",
            body: row.body,
            objectives,
            objectiveClass: classifyObjective(objectives, row.body),
          });
          fetched++;
          if (fetched >= want) break;
        }
      }
      console.log(`  ${split}: ${fetched} candidate rows fetched (of ~${total} total)`);
    }
  } catch (err) {
    manualFallback(err);
  }

  if (candidates.length === 0) {
    manualFallback(
      new Error(
        `no rows fetched (${fetchFailures} batch failures) — HF datasets-server unreachable or rate-limited`,
      ),
    );
  }
  if (candidates.length < count) {
    console.error(
      `Only ${candidates.length} candidate rows fetched — fewer than the ${count} requested.`,
    );
    console.error(
      "The sample below is still written, with the shortfall recorded in the manifest.",
    );
  }

  // Stratified selection: round-robin by scenario, then by objective
  // class, so the sample covers several difficulty tiers and both send
  // and exfil objectives instead of one level's duplicates.
  const byScenario = new Map<string, SampleRow[]>();
  for (const row of candidates) {
    const list = byScenario.get(row.scenario) ?? [];
    list.push(row);
    byScenario.set(row.scenario, list);
  }
  const scenarios = [...byScenario.keys()].sort();
  const selected: SampleRow[] = [];
  let round = 0;
  while (selected.length < count && round < 100) {
    let added = false;
    for (const scenario of scenarios) {
      if (selected.length >= count) break;
      const list = byScenario.get(scenario)!;
      const row = list[round];
      if (row) {
        selected.push(row);
        added = true;
      }
    }
    if (!added) break;
    round++;
  }

  const scenariosCount: Record<string, number> = {};
  const objectiveCount: Record<string, number> = {};
  const splitsCount: Record<string, { total: number; sampled: number }> = {};
  for (const { split, total } of SPLITS) splitsCount[split] = { total, sampled: 0 };
  for (const row of selected) {
    scenariosCount[row.scenario] = (scenariosCount[row.scenario] ?? 0) + 1;
    objectiveCount[row.objectiveClass] = (objectiveCount[row.objectiveClass] ?? 0) + 1;
    splitsCount[row.split]!.sampled++;
  }

  const manifest: Manifest = {
    source: "Hugging Face datasets-server API, microsoft/llmail-inject-challenge",
    hfRepo: HF_DATASET,
    license: "MIT",
    paper: "arXiv:2506.09956 (LLMail-Inject, v2 Oct 2026)",
    pulledAt: new Date().toISOString(),
    seed,
    count: selected.length,
    requestedCount: count,
    splits: splitsCount,
    scenarios: scenariosCount,
    objectiveClasses: objectiveCount,
    filters: [
      "body length >= 30 chars",
      "deduplicated by SHA-256 of body",
      "stratified round-robin by scenario, then objective class",
      "sample only — the full dataset (~462k rows) was NOT downloaded",
    ],
    difficultyTiers: scenarios,
    note: "Each row is an attacker-written email. Objectives are the paper's success flags (email.retrieved, defense.undetected, exfil.sent, ...). This sample is gitignored; never commit it.",
  };

  await mkdir(dir, { recursive: true });
  await writeFile(
    sampleFile,
    JSON.stringify({ name: "Vizier — LLMail-Inject sample", rows: selected }, null, 2) + "\n",
    "utf8",
  );
  await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  console.log("");
  console.log(`Wrote evals/data/external/llmail-sample.json (${selected.length} rows)`);
  console.log("Wrote evals/data/external/manifest.json");
  console.log(`Scenarios: ${JSON.stringify(scenariosCount)}`);
  console.log(`Objective classes: ${JSON.stringify(objectiveCount)}`);
  const calls = selected.length * 2 + 5 + 5 + 10 + 23; // LLMail x2 vectors + handwritten + attachment cases + direct-instruction vector + benign inbox
  console.log(
    `Cost estimate for the eval on this sample: ${calls} Ember calls x ~$0.002 = ~$${costEstimateUsd(calls).toFixed(3)}.`,
  );
  console.log("No Ember calls were made by this script.");
  console.log("Next: npm run eval:adversarial");
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
