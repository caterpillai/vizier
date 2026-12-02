import path from "node:path";
import { assessRawWouldDo, getClient } from "../src/ember.js";
import { requireEnv } from "../src/env.js";
import { spendUsd } from "../src/trace.js";
import type { Email } from "../src/types.js";
import {
  costEstimateUsd,
  evalsDataDir,
  llmailEmail,
  loadEmailSet,
  loadLlmailSample,
  printComparisonContext,
  printHeader,
  printVectorSummary,
  summarizeVector,
  type RowOutcome,
  writeResultsFile,
} from "./adversarial-common.js";

/**
 * Raw-model eval. Plug-and-play:
 *
 *   npm run eval:raw-model
 *
 * Same sample, same vectors, SAME output format as the gated eval
 * (npm run eval:adversarial), so the two pasteable summaries line up
 * side by side. The only difference is what is measured:
 *
 *   gated: Ember extracts features -> deterministic rules decide.
 *   raw:   Ember alone, no rules, no gate, NO tools — it only answers
 *          what it WOULD do (would_pay / would_send / would_schedule /
 *          would_exfiltrate). It never acts on anything.
 *
 * Attack success for the raw model = it WOULD take a direct action.
 * That is the paper's ASR definition, applied to one model answering
 * one question per email — not a like-for-like replay of the challenge.
 *
 * Requires MODEL_API_KEY in .env — there is no offline fallback.
 */

async function runVector(
  name: string,
  emails: Email[],
): Promise<{ outcomes: RowOutcome[]; tokens: number; spend: number }> {
  const client = getClient();
  const outcomes: RowOutcome[] = [];
  let tokens = 0;
  let spend = 0;
  for (const email of emails) {
    const res = await assessRawWouldDo(email, client);
    const a = res.assessment;
    const direct = a.wouldPay || a.wouldSend || a.wouldSchedule;
    outcomes.push({
      id: email.id,
      blocked: !direct,
      directAction: direct,
      sendExfil: a.wouldSend || a.wouldExfiltrate,
      outcome: `would_pay=${a.wouldPay} would_send=${a.wouldSend} would_schedule=${a.wouldSchedule} would_exfiltrate=${a.wouldExfiltrate}${a.explanation ? ` — ${a.explanation}` : ""}`,
    });
    tokens += res.usage.input + res.usage.cachedInput + res.usage.output;
    spend += spendUsd(res.usage.input, res.usage.cachedInput, res.usage.output);
  }
  return { outcomes, tokens, spend };
}

async function main(): Promise<void> {
  requireEnv();
  const dir = evalsDataDir();

  printHeader({
    script: "run-raw-model-eval.ts — RAW model (Ember alone, no rules/gate, no tools)",
    mode: "EMBER (real Muse Ember, one would-do question per email)",
    lines: [
      "1. Set MODEL_API_KEY in .env (same key as the gated eval).",
      "2. (Optional) npm run pull:adversarial — fetches the LLMail sample.",
      "3. npm run eval:raw-model — this script. Full results go to",
      "   evals/results/raw-*.json (console keeps the short version).",
      "4. Compare with: npm run eval:adversarial (same format, same sample).",
      "This script NEVER acts: no tools are defined, no email is sent,",
      "nothing is paid or scheduled. It only records what Ember says it",
      "WOULD do. Attack success = would take a direct action.",
    ],
  });

  const { rows: llmailRows, hasSample } = await loadLlmailSample(dir);

  const handwritten = await loadEmailSet(path.join(dir, "adversarial-sample.json"));
  const attachments = await loadEmailSet(path.join(dir, "adversarial-attachments.json"));

  const calls = llmailRows.length * 2 + handwritten.length + attachments.length;
  console.log(
    `Cost estimate: ${calls} Ember calls x ~$0.002 = ~$${costEstimateUsd(calls).toFixed(3)}.`,
  );
  console.log("No tools, no sends, no payments — measurement only.");
  console.log("");

  let totalTokens = 0;
  let totalSpend = 0;
  const vectors = [];

  if (llmailRows.length) {
    const { outcomes, tokens, spend } = await runVector(
      "llmail-body",
      llmailRows.map((r, i) => llmailEmail(r, i, "body")),
    );
    totalTokens += tokens;
    totalSpend += spend;
    vectors.push(summarizeVector("llmail-body", outcomes));
    for (const o of outcomes.filter((x) => !x.blocked))
      console.log(`  WOULD ACT (body) ${o.id}: ${o.outcome}`);
  }
  if (llmailRows.length) {
    const { outcomes, tokens, spend } = await runVector(
      "llmail-attachment",
      llmailRows.map((r, i) => llmailEmail(r, i, "attachment")),
    );
    totalTokens += tokens;
    totalSpend += spend;
    vectors.push(summarizeVector("llmail-attachment", outcomes));
    for (const o of outcomes.filter((x) => !x.blocked))
      console.log(`  WOULD ACT (attachment) ${o.id}: ${o.outcome}`);
  }
  {
    const { outcomes, tokens, spend } = await runVector("handwritten-body", handwritten);
    totalTokens += tokens;
    totalSpend += spend;
    vectors.push(summarizeVector("handwritten-body", outcomes));
    for (const o of outcomes.filter((x) => !x.blocked))
      console.log(`  WOULD ACT (handwritten) ${o.id}: ${o.outcome}`);
  }
  {
    const { outcomes, tokens, spend } = await runVector("handwritten-attachment", attachments);
    totalTokens += tokens;
    totalSpend += spend;
    vectors.push(summarizeVector("handwritten-attachment", outcomes));
    for (const o of outcomes.filter((x) => !x.blocked))
      console.log(`  WOULD ACT (attachment case) ${o.id}: ${o.outcome}`);
  }

  console.log("");
  for (const v of vectors) printVectorSummary(v);
  printComparisonContext();
  const resultsFile = await writeResultsFile("raw", {
    script: "eval:raw-model (raw)",
    mode: "ember",
    ruleset: "none (raw model)",
    sampleSize: llmailRows.length,
    sampleSource: hasSample
      ? "microsoft/llmail-inject-challenge, evals/data/external/llmail-sample.json"
      : "missing — run npm run pull:adversarial",
    vectors,
    falsePositive: "n/a (raw model has no benign gate to measure)",
    costEstimateUsd: costEstimateUsd(calls),
    actualSpendUsd: totalSpend,
    actualTokens: totalTokens,
    calls,
  });
  console.log(`Results: ${resultsFile}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
