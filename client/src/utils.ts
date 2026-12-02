import type { DecisionResult, Email, RuleMatch } from "./types";

export function truncate(s: string | null | undefined, n: number): string {
  const t = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

export function matchSummary(match: RuleMatch | undefined): string {
  if (!match) return "—";
  if (match.type === "predicate") return JSON.stringify(match.condition);
  if (match.type === "semantic")
    return (match.labels || []).join(", ") + " (" + (match.logic || "any") + ")";
  return JSON.stringify(match.predicate) + " + " + (match.labels || []).join(", ");
}

export interface LeafCondition {
  field: string;
  op: string;
  value: unknown;
}

export function leafCondition(c: unknown): LeafCondition {
  if (!c || typeof c !== "object") return { field: "", op: "==", value: "" };
  const obj = c as {
    all?: unknown[];
    any?: unknown[];
    field?: string;
    op?: string;
    value?: unknown;
  };
  if (obj.all?.[0]) return leafCondition(obj.all[0]);
  if (obj.any?.[0]) return leafCondition(obj.any[0]);
  return { field: obj.field || "", op: obj.op || "==", value: obj.value ?? "" };
}

export function parseValue(raw: string): unknown {
  const t = String(raw ?? "").trim();
  if (!t) return null;
  try {
    return JSON.parse(t) as unknown;
  } catch {
    return t;
  }
}

export function askSummaryFor(email: Email, result: DecisionResult | undefined): string {
  if (result?.features?.summary) return truncate(result.features.summary, 140);
  if (result?.explanation) return truncate(result.explanation, 140);
  return truncate(email.subject + " — " + (email.body || ""), 140);
}

/** Demo-safe sender display: masks the name to first letters and the
 *  address ("A••• L••• <a•••@•••>"). Display-only — search still matches raw. */
export function maskSender(from: string | null | undefined): string {
  const raw = String(from ?? "");
  const m = /^(.*)<([^<>@\s]+@[^<>@\s]+)>$/.exec(raw.trim());
  const name = m ? m[1].trim() : "";
  const addr = m ? (m[2] as string) : raw.trim();
  const at = addr.indexOf("@");
  const masked = at > 0 ? addr[0] + "•••@•••" : addr ? "•••" : "";
  if (!masked) return raw;
  const maskedName = name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w[0] ? w[0] + "•••" : "•••"))
    .join(" ");
  return maskedName ? `${maskedName} <${masked}>` : masked;
}
