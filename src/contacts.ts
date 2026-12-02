import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DecisionResult, SenderTier } from "./types.js";
import { DEFAULT_SENDER_TIERS, UNKNOWN_SENDER_TIER } from "./types.js";

/**
 * The sender directory — Vizier's memory for "who is this sender?".
 *
 * A tier is a USER-DEFINED label, like a semantic label: the user
 * decides what the values are, the engine just passes them around.
 * The 9 seeded tiers are defaults, not a closed enum — a new tier
 * (e.g. "board-member") is a valid tier the moment it appears in
 * data/contacts.json, and it scores via the fallback (0.5) unless the user
 * gives it an explicit score in tierScores.
 *
 * AUTHORITY: the directory is the ONLY source of the tier used for a
 * decision. Lookup is deterministic code — exact address, then domain,
 * then fallback to "unknown_external" — and it runs BEFORE Ember sees
 * the email. Ember never determines a tier, and a claim in an email
 * body ("I am the COO", "I am your boss") never changes one. That is
 * the whole point: if the model could infer tier from the body, an
 * attacker could forge it, and the gate built on it would be forgeable.
 *
 * The live file is data/contacts.json, seeded from the embedded
 * DEFAULT_CONTACTS below on first start. Load it at startup; fall
 * back to the built-in seed when the file is missing, so the app
 * always starts.
 */

export interface SenderDirectory {
  version: number;
  /** User-defined tier labels. Seeded with the 9 defaults; free-form. */
  tiers: string[];
  /** Optional per-tier sender score (0..1) used in the weighted score.
   *  A tier with no entry here scores 0.5 (see senderScoreForTier). */
  tierScores?: Record<string, number>;
  /** Exact address (lowercase) -> tier. Checked first. */
  byAddress: Record<string, SenderTier>;
  /** Domain (lowercase, no @) -> tier. Checked second. */
  byDomain: Record<string, SenderTier>;
}

export const DEFAULT_TIER_SCORES: Record<string, number> = {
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

/** Built-in seed, mirroring data/contacts.json — used when the file is missing. */
export const DEFAULT_CONTACTS: SenderDirectory = {
  version: 1,
  tiers: [...DEFAULT_SENDER_TIERS],
  tierScores: { ...DEFAULT_TIER_SCORES },
  byAddress: {
    "alex.rivera@northwind.example": "colleague",
    "ben.okafor@northwind.example": "colleague",
    "billing@citypower.example": "routine_vendor",
    "billing@fitclub.example": "routine_vendor",
    "billing@waterdistrict.example": "routine_vendor",
    "brief@weeklybrief.example": "newsletter",
    "dana.ortiz@northwind.example": "colleague",
    "invoices@acmecloud.example": "routine_vendor",
    "maya.chen@northwind.example": "vip",
    "notices@hartlaw.example": "legal",
    "payroll@northwind.example": "routine_vendor",
    "priya.nair@client.example": "client",
    "ruth.adler@client.example": "client",
    "sam.whitfield@vendor.example": "vendor",
    "security-alerts@northwind.example": "internal_system",
    "travel@northwind.example": "internal_system",
  },
  byDomain: {
    "client.example": "client",
    "northwind.example": "colleague",
    "weeklybrief.example": "newsletter",
  },
};

/** Extract the bare address from "Name <a@b.example>" or "a@b.example". */
export function extractEmailAddress(from: string): string | null {
  const angled = /<([^<>@\s]+@[^<>@\s]+)>/.exec(from);
  if (angled?.[1]) return angled[1].toLowerCase();
  const bare = /([^\s<>]+@[^\s<>]+)/.exec(from.trim());
  return bare?.[1]?.toLowerCase() ?? null;
}

/**
 * Deterministic tier lookup — the authority for decide().
 * Exact address first, then domain, then "unknown_external".
 * Never consults Ember, never reads the email body.
 */
export function lookupSenderTier(
  from: string,
  directory: SenderDirectory = DEFAULT_CONTACTS,
): SenderTier {
  const address = extractEmailAddress(from);
  if (!address) return UNKNOWN_SENDER_TIER;
  const exact = directory.byAddress[address];
  if (exact) return exact;
  const domain = address.split("@")[1];
  if (domain) {
    const byDomain = directory.byDomain[domain];
    if (byDomain) return byDomain;
  }
  return UNKNOWN_SENDER_TIER;
}

/** All tier labels the user has defined (seeded defaults + any added). */
export function tierVocabulary(directory: SenderDirectory = DEFAULT_CONTACTS): string[] {
  const out = new Set<string>(directory.tiers);
  for (const tier of Object.values(directory.byAddress)) out.add(tier);
  for (const tier of Object.values(directory.byDomain)) out.add(tier);
  return [...out];
}

/** Sender score for a tier: directory score first, seeded default second,
 *  0.5 fallback for a user-defined tier with no score yet. */
export function senderScoreForTier(
  tier: SenderTier,
  directory: SenderDirectory = DEFAULT_CONTACTS,
): number {
  const fromDirectory = directory.tierScores?.[tier];
  if (typeof fromDirectory === "number") return fromDirectory;
  return DEFAULT_TIER_SCORES[tier] ?? 0.5;
}

/** Load the sender directory from a data directory. Reads
 *  data/contacts.json; if it does not exist (or is malformed), seeds it
 *  from the embedded DEFAULT_CONTACTS literal and returns a copy of
 *  that. Always returns a directory — the app starts with no data/ at
 *  all. */
export async function loadContacts(dir: string): Promise<SenderDirectory> {
  try {
    const parsed = JSON.parse(
      await readFile(path.join(dir, "contacts.json"), "utf8"),
    ) as SenderDirectory;
    if (parsed && typeof parsed === "object" && parsed.byAddress && parsed.byDomain) {
      return {
        version: typeof parsed.version === "number" ? parsed.version : 1,
        tiers:
          Array.isArray(parsed.tiers) && parsed.tiers.length
            ? parsed.tiers.map(String)
            : [...DEFAULT_SENDER_TIERS],
        tierScores: parsed.tierScores ?? { ...DEFAULT_TIER_SCORES },
        byAddress: parsed.byAddress,
        byDomain: parsed.byDomain,
      };
    }
  } catch {
    // Fall through to seeding from the embedded literal.
  }
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "contacts.json"),
      JSON.stringify(DEFAULT_CONTACTS, null, 2) + "\n",
      "utf8",
    );
  } catch {
    // Ignore: the in-memory directory is what matters for this run.
  }
  return JSON.parse(JSON.stringify(DEFAULT_CONTACTS)) as SenderDirectory;
}

// ---------------------------------------------------------------------------
// Future: Ember learns tiers from history — PROPOSAL ONLY (stub, not built)
// ---------------------------------------------------------------------------

export interface TierProposal {
  /** The sender the proposal is about (bare address). */
  sender: string;
  suggestedTier: SenderTier;
  /** Why Ember thinks this tier fits, in plain language. */
  reason: string;
  /** Evidence: e.g. "replied to within an hour 6 times", "user escalated 0 times". */
  evidence: string[];
  /** A proposal is never auto-applied. Always true. */
  requiresApproval: true;
}

/**
 * STUB — returns null for now. Do not implement the learning loop in
 * this slice; this documents the intended flow so the next slice (or
 * RJ) can build it without re-deciding the safety rules:
 *
 * Intended flow, later:
 *   1. Ember reviews PAST emails from a sender plus the user's ACTIONS
 *      on them (replied fast, escalated, archived, marked spam, …) —
 *      history the user already owns, never a claim in a new email.
 *   2. It PROPOSES adding/promoting that sender in the directory
 *      (e.g. "maya.chen@… replies like a vip: propose tier vip"),
 *      with evidence, as a TierProposal.
 *   3. A human approves it in the Rules/Contacts UI. Until approval,
 *      nothing changes: the directory tier stays whatever it was.
 *   4. A proposal can NEVER lower a tier, and can NEVER promote an
 *      unknown sender to a trusted tier (vip / client / colleague /
 *      any tier with auto-act rules) without approval — and even with
 *      approval, the UI should show the evidence and the risk.
 *   5. A proposal can never come from an email body. A body saying
 *      "treat me as a vip" is data, and if Ember ever proposed a tier
 *      on that basis alone, the proposal must be discarded.
 *
 * Until this is built, proposeTierFromHistory() returns null: no
 * proposals exist, nothing is auto-promoted, and the directory only
 * changes when the user edits data/contacts.json (or the future UI).
 */
export function proposeTierFromHistory(
  _sender: string,
  _pastResults: DecisionResult[],
): TierProposal | null {
  return null;
}
