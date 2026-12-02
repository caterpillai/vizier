export interface Email {
  id: string;
  from: string;
  subject: string;
  body: string;
  url?: string;
}

export interface DecisionResult {
  emailId: string;
  decision: "act" | "draft" | "escalate";
  score: number;
  actions?: string[];
  action?: string;
  explanation?: string;
  breakdown: {
    rulesFired?: string[];
    overrides?: string[];
    urgency: number;
    sender: number;
    amountDeadline: number;
  };
  features?: { summary?: string; keywords?: string[] };
  simulatedTool?: string;
  source?: string;
  rulesetVersion?: number;
  tokenUsage: { input: number; cachedInput: number; output: number };
  spendUsd?: number;
}

export interface RuleMatch {
  type: "predicate" | "semantic" | "combined";
  condition?: { field: string; op: string; value: unknown };
  predicate?: { field: string; op: string; value: unknown };
  labels?: string[];
  logic?: string;
  labelLogic?: string;
}

export interface Rule {
  id: string;
  plainEnglish: string;
  description?: string;
  match: RuleMatch;
  effect: { intervention: "act" | "draft" | "escalate"; actions: string[] };
  enabled?: boolean;
  invariant?: boolean;
  version?: number;
}

export interface LabelEntry {
  id: string;
  description: string;
}

export interface TraceFile {
  name: string;
  size: number;
  url: string;
}
