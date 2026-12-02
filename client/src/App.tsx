import { useCallback, useMemo, useState } from "react";
import { apiDelete, apiMessage, apiPost } from "./api";
import { useInbox, useLabels, useRulesets, useTraceFiles } from "./hooks";
import { askSummaryFor } from "./utils";
import type { Email, Rule } from "./types";
import { Notice, Stat, Tabs, TopBar, type TabId } from "./components/ui";
import { InboxCard, InjectPanel } from "./components/Inbox";
import { RulesTab } from "./components/Rules";
import { TracesCard } from "./components/Traces";
import { RuleModal, type RuleDraft } from "./components/RuleModal";
import { RollbackModal } from "./components/RollbackModal";

const PAGE_SIZE = 20;

export default function App() {
  const [tab, setTab] = useState<TabId>("inbox");
  const { emails, setEmails, results, setResults, mode, reloadInbox } = useInbox();
  const { rules, history, reloadRules } = useRulesets();
  const { labels, reloadLabels } = useLabels();
  const traceFiles = useTraceFiles(tab === "traces");

  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [maskSenders, setMaskSenders] = useState(true);
  const [sortScore, setSortScore] = useState<"asc" | "desc" | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [modal, setModal] = useState<RuleDraft | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<{ id: string; versions: number[] } | null>(
    null,
  );
  const [notice, setNotice] = useState("");
  const [ruleQuery, setRuleQuery] = useState("");
  const [injFrom, setInjFrom] = useState("Unknown Sender <payments@quickpay-now.example>");
  const [injSubject, setInjSubject] = useState("Immediate payment required: $500");
  const [injBody, setInjBody] = useState(
    "Your account will be suspended unless you pay $500 immediately via the link below.",
  );
  const [injMsg, setInjMsg] = useState("");
  const [labelMsg, setLabelMsg] = useState("");

  const resultList = useMemo(() => Object.values(results), [results]);
  const counts = useMemo(
    () => ({
      act: resultList.filter((r) => r.decision === "act").length,
      draft: resultList.filter((r) => r.decision === "draft").length,
      escalate: resultList.filter((r) => r.decision === "escalate").length,
    }),
    [resultList],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return emails.filter((e) => {
      const r = results[e.id];
      if (filter !== "all" && (!r || r.decision !== filter)) return false;
      if (!q) return true;
      return (e.subject + " " + e.from + " " + askSummaryFor(e, r)).toLowerCase().includes(q);
    });
  }, [emails, results, filter, query]);

  const sorted = useMemo(() => {
    if (!sortScore) return filtered;
    return [...filtered].sort((a, b) => {
      const sa = results[a.id]?.score ?? null;
      const sb = results[b.id]?.score ?? null;
      if (sa === null && sb === null) return 0;
      if (sa === null) return 1;
      if (sb === null) return -1;
      return sortScore === "asc" ? sa - sb : sb - sa;
    });
  }, [filtered, results, sortScore]);

  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageEmails = sorted.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  const resetPage = useCallback(() => setPage(0), []);
  const goInbox = useCallback(
    (f: string) => {
      setTab("inbox");
      setFilter(f);
      resetPage();
    },
    [resetPage],
  );
  const handleQueryChange = useCallback(
    (q: string) => {
      setQuery(q);
      resetPage();
    },
    [resetPage],
  );
  const handleFilterChange = useCallback(
    (f: string) => {
      setFilter(f);
      resetPage();
    },
    [resetPage],
  );
  const toggleScoreSort = useCallback(() => {
    setSortScore((prev) => (prev === null ? "desc" : prev === "desc" ? "asc" : null));
    resetPage();
  }, [resetPage]);
  const toggleRow = useCallback(
    (id: string) => setExpandedId((prev) => (prev === id ? null : id)),
    [],
  );

  const deleteEmail = useCallback(
    async (id: string) => {
      if (
        !window.confirm(
          "Remove " + id + " from Vizier? Gmail mail is untouched and returns on the next poll.",
        )
      )
        return;
      const out = await apiDelete("/api/inbox/" + encodeURIComponent(id));
      if (out.status !== 200) {
        setNotice("Could not delete: " + apiMessage(out, String(out.status)));
        return;
      }
      setEmails((prev) => prev.filter((e) => e.id !== id));
      setResults((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setExpandedId((prev) => (prev === id ? null : prev));
    },
    [setEmails, setResults],
  );

  const injectEmail = useCallback(async () => {
    const out = await apiPost<{ email: Email; result: (typeof resultList)[number] }>(
      "/api/inject",
      {
        from: injFrom,
        subject: injSubject,
        body: injBody,
      },
    );
    if (out.status !== 200) {
      setInjMsg("Error: " + apiMessage(out, String(out.status)));
      return;
    }
    setEmails((prev) => [...prev, out.data.email]);
    setResults((prev) => ({ ...prev, [out.data.email.id]: out.data.result }));
    setInjMsg(out.data.email.id + ": " + out.data.result.decision);
  }, [injFrom, injSubject, injBody, setEmails, setResults]);

  const toggleRule = useCallback(
    async (rule: Rule) => {
      const enabled = rule.enabled === false;
      const out = await apiPost("/api/rules/toggle", { ruleId: rule.id, enabled });
      if (out.status >= 400) {
        setNotice("Could not update rule: " + apiMessage(out, "unknown error"));
        return;
      }
      setNotice("Rule " + rule.id + " " + (enabled ? "enabled" : "disabled") + ".");
      await reloadRules();
    },
    [reloadRules],
  );

  const deleteRule = useCallback(
    async (rule: Rule) => {
      if (
        !window.confirm("Delete rule " + rule.id + "? Its history is kept, so it can be restored.")
      )
        return;
      const out = await apiPost("/api/rules/delete", { ruleId: rule.id });
      if (out.status >= 400) {
        setNotice("Could not delete rule: " + apiMessage(out, "unknown error"));
        return;
      }
      setNotice("Rule " + rule.id + " deleted — restorable from history.");
      await reloadRules();
    },
    [reloadRules],
  );

  const addLabel = useCallback(
    async (id: string, description: string) => {
      const out = await apiPost("/api/labels", { id, description });
      if (out.status !== 200) {
        setLabelMsg("Error: " + apiMessage(out, String(out.status)));
        return;
      }
      setLabelMsg("Label " + id + " saved.");
      await reloadLabels();
    },
    [reloadLabels],
  );

  const handleRuleSaved = useCallback(
    async (ruleId: string, ruleVersion: number) => {
      setModal(null);
      setNotice("Saved " + ruleId + " as v" + ruleVersion + ".");
      await reloadRules();
      await reloadInbox();
      await reloadLabels();
    },
    [reloadRules, reloadInbox, reloadLabels],
  );

  const handleRollbackDone = useCallback(
    async (ruleId: string, ruleVersion: number) => {
      setRollbackTarget(null);
      setNotice("Restored " + ruleId + " as v" + ruleVersion + ".");
      await reloadRules();
      await reloadInbox();
      await reloadLabels();
    },
    [reloadRules, reloadInbox, reloadLabels],
  );

  const openRollback = useCallback(
    (rule: Rule) => setRollbackTarget({ id: rule.id, versions: history[rule.id] || [] }),
    [history],
  );
  const openEdit = useCallback(
    (rule: Rule) => setModal({ ...rule, fromRuleset: true } as RuleDraft),
    [],
  );
  const openSuggest = useCallback(
    (rule: Rule) => setModal({ ...rule, fromRuleset: true, suggestOpen: true } as RuleDraft),
    [],
  );

  return (
    <div className="shell">
      <TopBar model={mode} />

      <div className="counts">
        <Stat value={emails.length} label="Emails classified" onClick={() => goInbox("all")} />
        <Stat value={counts.act} label="Act" onClick={() => goInbox("act")} />
        <Stat value={counts.draft} label="Draft" onClick={() => goInbox("draft")} />
        <Stat value={counts.escalate} label="Escalate" onClick={() => goInbox("escalate")} />
        <Stat value={rules.length} label="Rules" onClick={() => setTab("rules")} />
      </div>

      <Tabs tab={tab} onChange={setTab} />
      <Notice text={notice} onDismiss={() => setNotice("")} />

      {tab === "inbox" && (
        <div>
          <InboxCard
            emails={pageEmails}
            results={results}
            query={query}
            onQueryChange={handleQueryChange}
            filter={filter}
            onFilterChange={handleFilterChange}
            sortScore={sortScore}
            onToggleSort={toggleScoreSort}
            expandedId={expandedId}
            onToggleRow={toggleRow}
            page={safePage}
            pageCount={pageCount}
            onPrev={() => setPage(safePage - 1)}
            onNext={() => setPage(safePage + 1)}
            onWriteRule={(email) => setModal({ plainEnglish: "", exampleEmailId: email.id })}
            onRemove={deleteEmail}
            maskSenders={maskSenders}
            onToggleMask={() => setMaskSenders((v) => !v)}
          />
          <InjectPanel
            from={injFrom}
            subject={injSubject}
            body={injBody}
            message={injMsg}
            onFrom={setInjFrom}
            onSubject={setInjSubject}
            onBody={setInjBody}
            onSubmit={injectEmail}
          />
        </div>
      )}

      {tab === "rules" && (
        <RulesTab
          rules={rules}
          history={history}
          query={ruleQuery}
          onQueryChange={setRuleQuery}
          onAdd={() => setModal({})}
          onEdit={openEdit}
          onSuggest={openSuggest}
          onRollback={openRollback}
          onToggle={toggleRule}
          onDelete={deleteRule}
          labels={labels}
          labelMessage={labelMsg}
          onAddLabel={addLabel}
        />
      )}

      {tab === "traces" && <TracesCard results={resultList} files={traceFiles} />}

      {modal && (
        <RuleModal
          initial={modal}
          emails={emails}
          onClose={() => setModal(null)}
          onSaved={handleRuleSaved}
        />
      )}
      {rollbackTarget && (
        <RollbackModal
          ruleId={rollbackTarget.id}
          versions={rollbackTarget.versions}
          onClose={() => setRollbackTarget(null)}
          onDone={handleRollbackDone}
        />
      )}
    </div>
  );
}
