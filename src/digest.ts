import type { DecisionResult } from "./types.js";

/**
 * Catch-up digest — "what happened since I last checked in?"
 *
 * Vizier is meant for someone who does not live in their inbox: a busy
 * founder, a family inbox, anyone who checks in once a day and only wants
 * to read what needs them. The digest is a deterministic view over the
 * decisions already made in the last run — no new LLM call, no new spend.
 *
 * The server keeps a "seen" checkpoint: the set of email ids the user has
 * already caught up on. A digest splits the last run into new vs already
 * seen, escalated first (those need a human), then drafts (those need a
 * review), then what Vizier already handled on its own. Marking as seen
 * moves the checkpoint forward; it never deletes a decision or a trace.
 */

export interface DigestItem {
  emailId: string;
  subject: string;
  from: string;
  decision: DecisionResult["decision"];
  action: string;
  score: number;
  isNew: boolean;
}

export interface Digest {
  generatedAt: string;
  total: number;
  newCount: number;
  seenCount: number;
  escalated: DigestItem[];
  drafts: DigestItem[];
  acted: DigestItem[];
  /** One plain-English paragraph, suitable for the top of the UI. */
  summary: string;
  lines: string[];
}

export function buildDigest(
  results: DecisionResult[],
  seen: Set<string>,
  lookup: Map<string, { subject: string; from: string }> = new Map(),
): Digest {
  const items: DigestItem[] = results.map((r) => {
    const meta = lookup.get(r.emailId);
    return {
      emailId: r.emailId,
      subject: meta?.subject ?? r.emailId,
      from: meta?.from ?? "",
      decision: r.decision,
      action: r.action,
      score: r.score,
      isNew: !seen.has(r.emailId),
    };
  });
  const escalated = items.filter((i) => i.decision === "escalate");
  const drafts = items.filter((i) => i.decision === "draft");
  const acted = items.filter((i) => i.decision === "act");
  const newCount = items.filter((i) => i.isNew).length;
  const newEscalated = escalated.filter((i) => i.isNew);
  const newDrafts = drafts.filter((i) => i.isNew);
  const newActed = acted.filter((i) => i.isNew);

  const actedByAction = new Map<string, number>();
  for (const i of newActed) actedByAction.set(i.action, (actedByAction.get(i.action) ?? 0) + 1);
  const actedBits = [...actedByAction.entries()]
    .map(([a, n]) => `${n} ${a.replaceAll("_", " ")}`)
    .join(", ");

  const summary = [
    `Since you last checked in: ${newCount} new ${newCount === 1 ? "email" : "emails"}.`,
    newEscalated.length
      ? `${newEscalated.length} need${newEscalated.length === 1 ? "s" : ""} you — escalated.`
      : "Nothing escalated.",
    newDrafts.length
      ? `${newDrafts.length} draft${newDrafts.length === 1 ? "" : "s"} waiting for review.`
      : "No drafts waiting.",
    newActed.length
      ? `Vizier already handled ${newActed.length} on its own${actedBits ? ` (${actedBits})` : ""}.`
      : "Vizier handled nothing on its own.",
  ].join(" ");

  const lines = [
    summary,
    "",
    ...escalated.map((i) => `[ESCALATE${i.isNew ? " — NEW" : ""}] ${i.subject} — ${i.action}`),
    ...drafts.map((i) => `[DRAFT${i.isNew ? " — NEW" : ""}] ${i.subject} — ${i.action}`),
    ...acted.map((i) => `[ACTED${i.isNew ? " — NEW" : ""}] ${i.subject} — ${i.action}`),
  ];
  return {
    generatedAt: new Date().toISOString(),
    total: items.length,
    newCount,
    seenCount: items.length - newCount,
    escalated,
    drafts,
    acted,
    summary,
    lines,
  };
}
