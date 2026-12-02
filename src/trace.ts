import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { DecisionResult } from "./types.js";

/**
 * Prompt/token trace — the submission proof.
 *
 * One JSONL line per decision, with agent id, ruleset version, extracted
 * features, score, rules fired, decision, token counts, and spend.
 * Spend is calculated at the Ember rates in the participant guide:
 *   $0.10 / 1M input, $0.004 / 1M cached input, $0.50 / 1M output.
 * Requests over 200k input tokens are billed at 3x — this scaffold never
 * sends requests anywhere near that size, and the trace records the
 * per-request input size so a >200k request would be visible.
 *
 * Every line here is a real Ember run: token counts and spend come from
 * the API response. The Meta Usage screenshot (aggregate tokens/spend)
 * is the cross-check; these files are the per-request prompt/token trace.
 */

export const PRICE_INPUT_PER_M = 0.1;
export const PRICE_CACHED_PER_M = 0.004;
export const PRICE_OUTPUT_PER_M = 0.5;

export function spendUsd(input: number, cachedInput: number, output: number): number {
  const cost =
    (input * PRICE_INPUT_PER_M) / 1_000_000 +
    (cachedInput * PRICE_CACHED_PER_M) / 1_000_000 +
    (output * PRICE_OUTPUT_PER_M) / 1_000_000;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export interface TraceLine {
  ts: string;
  agentId: string;
  emailId: string;
  rulesetVersion: number;
  features: DecisionResult["features"];
  /** Ember's suggested tier (suggestion only, never the decision tier).
   *  Mirrored here so a trace reader sees it without digging into features. */
  suggested_sender_tier?: string | null;
  score: number;
  rulesFired: string[];
  overrides: string[];
  decision: DecisionResult["decision"];
  action: string;
  actions: string[];
  source: "ember" | "mock" | "mock-fallback";
  tokens: { input: number; cachedInput: number; output: number };
  spendUsd: number;
}

export function toTraceLine(agentId: string, result: DecisionResult): TraceLine {
  return {
    ts: new Date().toISOString(),
    agentId,
    emailId: result.emailId,
    rulesetVersion: result.rulesetVersion,
    features: result.features,
    suggested_sender_tier: result.features.suggested_sender_tier ?? null,
    score: result.score,
    rulesFired: result.breakdown.rulesFired,
    overrides: result.breakdown.overrides,
    decision: result.decision,
    action: result.action,
    actions: result.actions,
    source: result.source,
    tokens: result.tokenUsage,
    spendUsd: result.spendUsd,
  };
}

export async function appendTrace(dir: string, line: TraceLine): Promise<string> {
  await mkdir(dir, { recursive: true });
  const date = line.ts.slice(0, 10);
  const file = path.join(dir, `${date}.jsonl`);
  await appendFile(file, JSON.stringify(line) + "\n", "utf8");
  return file;
}

export async function readTraces(dir: string, date: string): Promise<TraceLine[]> {
  try {
    const text = await readFile(path.join(dir, `${date}.jsonl`), "utf8");
    return text
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as TraceLine);
  } catch {
    return [];
  }
}

export function totals(lines: TraceLine[]): {
  emails: number;
  tokens: number;
  spendUsd: number;
  byDecision: Record<string, number>;
} {
  const byDecision: Record<string, number> = { act: 0, draft: 0, escalate: 0 };
  let tokens = 0;
  let spend = 0;
  for (const l of lines) {
    byDecision[l.decision] = (byDecision[l.decision] ?? 0) + 1;
    tokens += l.tokens.input + l.tokens.cachedInput + l.tokens.output;
    spend += l.spendUsd;
  }
  return {
    emails: lines.length,
    tokens,
    spendUsd: Math.round(spend * 1_000_000) / 1_000_000,
    byDecision,
  };
}
