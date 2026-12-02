import { useCallback, useEffect, useState } from "react";
import { apiGet } from "./api";
import type { DecisionResult, Email, LabelEntry, Rule, TraceFile } from "./types";

export function useInbox() {
  const [emails, setEmails] = useState<Email[]>([]);
  const [results, setResults] = useState<Record<string, DecisionResult>>({});
  const [mode, setMode] = useState("");

  const reload = useCallback(async () => {
    const inbox = await apiGet<{ emails?: Email[]; mode?: string }>("/api/inbox");
    setEmails(inbox.data.emails || []);
    setMode(inbox.data.mode || "");
    const res = await apiGet<{ results?: DecisionResult[] }>("/api/results");
    setResults(Object.fromEntries((res.data.results || []).map((r) => [r.emailId, r])));
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { emails, setEmails, results, setResults, mode, reloadInbox: reload };
}

export function useRulesets() {
  const [rules, setRules] = useState<Rule[]>([]);
  const [history, setHistory] = useState<Record<string, number[]>>({});

  const reload = useCallback(async () => {
    const rs = await apiGet<{ ruleset?: { rules?: Rule[] }; history?: Record<string, number[]> }>(
      "/api/rulesets",
    );
    setRules(rs.data.ruleset?.rules ?? []);
    setHistory(rs.data.history ?? {});
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { rules, history, reloadRules: reload };
}

export function useLabels() {
  const [labels, setLabels] = useState<LabelEntry[]>([]);

  const reload = useCallback(async () => {
    const out = await apiGet<{ labels?: LabelEntry[] }>("/api/labels");
    setLabels(out.data.labels || []);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { labels, reloadLabels: reload };
}

export function useTraceFiles(active: boolean) {
  const [files, setFiles] = useState<TraceFile[]>([]);

  useEffect(() => {
    if (!active) return;
    apiGet<{ files?: TraceFile[] }>("/api/traces").then((out) => setFiles(out.data.files || []));
  }, [active]);

  return files;
}
