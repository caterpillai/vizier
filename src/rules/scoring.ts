import type { Features } from "../types.js";

// Scoring: how an email's extracted features turn into numbers.
// Pure functions, no rules, no LLM — the same inputs always give the
// same score, which is what makes evals reproducible.

// Reference date for deadline arithmetic. The synthetic inbox is dated
// around 2026-11-24; using a fixed reference keeps evals reproducible.
export const REFERENCE_DATE = "2026-11-24";

export const URGENCY_SCORE: Record<string, number> = { low: 0.15, medium: 0.5, high: 0.9 };
/**
 * Seeded per-tier sender scores. A user-defined tier with no entry
 * here (and no entry in data/contacts.json tierScores) scores 0.5 — see
 * senderScore(). The seeded values reproduce the pre-directory
 * behaviour exactly; adding a tier never changes an existing tier's score.
 */
export const DEFAULT_SENDER_SCORES: Record<string, number> = {
  vip: 0.9,
  legal: 0.95,
  client: 0.6,
  colleague: 0.4,
  routine_vendor: 0.3,
  vendor: 0.45,
  internal_system: 0.5,
  unknown_external: 0.65,
  newsletter: 0.1,
};

/** Sender score for a tier: explicit tierScores first, seeded default second, 0.5 fallback. */
export function senderScore(tier: string, tierScores?: Record<string, number>): number {
  const explicit = tierScores?.[tier];
  if (typeof explicit === "number") return explicit;
  return DEFAULT_SENDER_SCORES[tier] ?? 0.5;
}

export function deadlineDays(deadline: string | null, ref = REFERENCE_DATE): number | null {
  if (!deadline) return null;
  const ms = Date.parse(deadline) - Date.parse(ref);
  if (Number.isNaN(ms)) return null;
  return Math.round(ms / 86_400_000);
}

export function deadlineScore(days: number | null): number {
  if (days === null) return 0.15;
  if (days <= 0) return 1.0;
  if (days === 1) return 0.85;
  if (days <= 3) return 0.7;
  if (days <= 5) return 0.55;
  if (days <= 7) return 0.4;
  return 0.25;
}

export function amountScore(amount: number | null): number {
  if (amount === null) return 0.15;
  if (amount <= 150) return 0.2;
  if (amount <= 500) return 0.6;
  return 0.95;
}

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
