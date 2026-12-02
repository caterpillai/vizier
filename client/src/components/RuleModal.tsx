import { memo, useState } from "react";
import { apiMessage, apiPost } from "../api";
import { leafCondition, parseValue } from "../utils";
import type { Email, Rule, RuleMatch } from "../types";
import { Field, ModalShell, PreviewBlock, type Flip } from "./ui";

export const KNOWN_ACTIONS = [
  "pay_bill",
  "schedule_event",
  "auto_reply",
  "send_email",
  "archive",
  "mark_spam",
  "summarize",
  "label",
  "draft_reply",
  "draft_payment_for_review",
  "draft_reply_with_proposed_times",
  "draft_reply_with_summary",
  "escalate_to_human",
];

export const RULE_OPS = ["==", "!=", ">", ">=", "<", "<=", "contains", "in", "includes"];

export interface RuleDraft {
  id?: string;
  fromRuleset?: boolean;
  suggestOpen?: boolean;
  plainEnglish?: string;
  exampleEmailId?: string;
  match?: RuleMatch;
  effect?: { intervention: "act" | "draft" | "escalate"; actions: string[] };
}

interface ParsedRule extends Rule {
  id: string;
}

interface PreviewData {
  rule: ParsedRule;
  downgraded?: boolean;
  reasons?: string[];
  preview: { flips: Flip[] };
  previewText: string;
}

const PlaintextTab = memo(function PlaintextTab({
  emails,
  initialText,
  initialExampleId,
  onSaved,
}: {
  emails: Email[];
  initialText: string;
  initialExampleId: string;
  onSaved: (ruleId: string, ruleVersion: number) => void;
}) {
  const [text, setText] = useState(initialText);
  const [exampleId, setExampleId] = useState(initialExampleId);
  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  async function doPreview() {
    const trimmed = text.trim();
    if (!trimmed) {
      setMessage("Describe the rule first.");
      return;
    }
    setMessage("Asking Ember…");
    const out = await apiPost<PreviewData>("/api/rules/preview", {
      plainEnglishRule: trimmed,
      exampleEmailIds: exampleId ? [exampleId] : undefined,
    });
    if (out.status !== 200) {
      setMessage("Rejected: " + apiMessage(out, "unknown error"));
      setPreview(null);
      return;
    }
    setPreview(out.data);
    setMessage(
      out.data.downgraded
        ? "Adjusted: " + (out.data.reasons || []).join("; ")
        : "Looks good — nothing saved yet.",
    );
  }

  async function save() {
    if (preview) {
      setSaving(true);
      const out = await apiPost<{ ruleId: string; ruleVersion: number }>("/api/rulesets", {
        rule: preview.rule,
      });
      setSaving(false);
      if (out.status >= 400) {
        setMessage("Not saved: " + apiMessage(out, "unknown error"));
        return;
      }
      onSaved(out.data.ruleId, out.data.ruleVersion);
      return;
    }
    await doPreview();
  }

  return (
    <div>
      <Field label="Rule">
        <textarea
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="e.g. Never auto-pay an invoice from a sender we have never paid before."
        />
      </Field>
      <Field label="Anchor it to an email (optional)">
        <select value={exampleId} onChange={(e) => setExampleId(e.target.value)}>
          <option value="">No example</option>
          {emails.map((e) => (
            <option key={e.id} value={e.id}>
              {e.id} — {e.subject}
            </option>
          ))}
        </select>
      </Field>
      <div className="stack">
        <button className="primary" onClick={doPreview}>
          Preview impact
        </button>
        <button className="primary" onClick={save} disabled={saving}>
          {saving ? "Saving…" : "Save rule"}
        </button>
      </div>
      {message && <p className="muted">{message}</p>}
      {preview && (
        <PreviewBlock
          heading={preview.rule.id}
          detail={preview.rule.plainEnglish}
          previewText={preview.previewText}
          flips={preview.preview.flips}
        />
      )}
    </div>
  );
});

interface StructuredForm {
  id: string;
  plain: string;
  matchType: RuleMatch["type"];
  labels: string;
  logic: string;
  field: string;
  op: string;
  value: string;
  intervention: "act" | "draft" | "escalate";
  actions: Set<string>;
}

function formFromRule(rule: Partial<Rule> | undefined): StructuredForm {
  const match = rule?.match;
  const cond =
    match?.type === "combined"
      ? leafCondition(match.predicate)
      : leafCondition(match?.type === "predicate" ? match.condition : undefined);
  return {
    id: (rule as { id?: string })?.id || "",
    plain: rule?.plainEnglish || "",
    matchType: match?.type || "semantic",
    labels: (match?.labels || []).join(", "),
    logic: match?.logic || match?.labelLogic || "any",
    field: cond.field,
    op: cond.op,
    value: Array.isArray(cond.value)
      ? (cond.value as unknown[]).join(", ")
      : String(cond.value ?? ""),
    intervention: rule?.effect?.intervention || "draft",
    actions: new Set(rule?.effect?.actions || []),
  };
}

const ActionsChecklist = memo(function ActionsChecklist({
  selected,
  onToggle,
}: {
  selected: Set<string>;
  onToggle: (action: string) => void;
}) {
  return (
    <div className="checkline">
      {KNOWN_ACTIONS.map((a) => (
        <label key={a}>
          <input type="checkbox" checked={selected.has(a)} onChange={() => onToggle(a)} /> {a}
        </label>
      ))}
    </div>
  );
});

const SuggestBox = memo(function SuggestBox({
  ruleId,
  onLoad,
}: {
  ruleId: string;
  onLoad: (rule: ParsedRule) => void;
}) {
  const [suggestion, setSuggestion] = useState("");
  const [suggested, setSuggested] = useState<PreviewData | null>(null);
  const [status, setStatus] = useState("");

  async function doSuggest() {
    if (!ruleId.trim() || !suggestion.trim()) {
      setStatus("Describe the change first.");
      return;
    }
    setStatus("Asking Ember…");
    const out = await apiPost<PreviewData>(
      "/api/rules/" + encodeURIComponent(ruleId.trim()) + "/suggest",
      {
        suggestion: suggestion.trim(),
      },
    );
    if (out.status !== 200) {
      setStatus("Not suggested: " + apiMessage(out, "unknown error"));
      return;
    }
    setSuggested(out.data);
    setStatus("Review the proposal below, then load it or discard it.");
  }

  return (
    <div className="suggest-box">
      <Field label="Ask Ember for a change">
        <textarea
          rows={2}
          value={suggestion}
          onChange={(e) => setSuggestion(e.target.value)}
          placeholder="e.g. Only auto-archive recruiter mail from known senders."
        />
      </Field>
      <div className="stack">
        <button onClick={doSuggest}>Get suggestion</button>
      </div>
      {suggested && (
        <PreviewBlock
          heading="Proposed change"
          detail={suggested.rule.plainEnglish}
          previewText={suggested.previewText}
          flips={suggested.preview.flips}
          actions={
            <>
              <button
                className="small"
                onClick={() => {
                  onLoad(suggested.rule);
                  setSuggested(null);
                }}
              >
                Load into editor
              </button>
              <button className="small" onClick={() => setSuggested(null)}>
                Discard
              </button>
            </>
          }
        />
      )}
      {status && <p className="muted">{status}</p>}
    </div>
  );
});

const StructuredTab = memo(function StructuredTab({
  initial,
  isEdit,
  onSaved,
}: {
  initial: RuleDraft;
  isEdit: boolean;
  onSaved: (ruleId: string, ruleVersion: number) => void;
}) {
  const [form, setForm] = useState<StructuredForm>(() => formFromRule(initial));
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);

  function patch(p: Partial<StructuredForm>) {
    setForm((f) => ({ ...f, ...p }));
  }

  function loadRule(rule: ParsedRule) {
    setForm(formFromRule(rule));
  }

  function toggleAction(action: string) {
    setForm((f) => {
      const next = new Set(f.actions);
      if (next.has(action)) next.delete(action);
      else next.add(action);
      return { ...f, actions: next };
    });
  }

  function collectRule(): Rule {
    const labels = form.labels
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const condition = { field: form.field.trim(), op: form.op, value: parseValue(form.value) };
    let match: RuleMatch;
    if (form.matchType === "predicate") match = { type: "predicate", condition };
    else if (form.matchType === "combined")
      match = { type: "combined", predicate: condition, labels, labelLogic: form.logic };
    else match = { type: "semantic", labels, logic: form.logic };
    return {
      id: form.id.trim(),
      plainEnglish: form.plain.trim(),
      description: form.plain.trim(),
      match,
      effect: { intervention: form.intervention, actions: [...form.actions] },
    };
  }

  async function save() {
    const rule = collectRule();
    if (!rule.id) {
      setStatus("Give the rule a kebab-case id.");
      return;
    }
    if (!rule.plainEnglish) {
      setStatus("Describe the rule in plain English.");
      return;
    }
    setSaving(true);
    const out = await apiPost<{ ruleId: string; ruleVersion: number }>("/api/rulesets", { rule });
    setSaving(false);
    if (out.status >= 400) {
      setStatus("Not saved: " + apiMessage(out, "unknown error"));
      return;
    }
    onSaved(out.data.ruleId, out.data.ruleVersion);
  }

  return (
    <div>
      <div className="form-2">
        <div>
          <Field label="Rule id">
            <input
              value={form.id}
              onChange={(e) => patch({ id: e.target.value })}
              placeholder="kebab-case-id"
            />
          </Field>
        </div>
        <div>
          <Field label="Match type">
            <select
              value={form.matchType}
              onChange={(e) => patch({ matchType: e.target.value as RuleMatch["type"] })}
            >
              <option value="predicate">predicate</option>
              <option value="semantic">semantic</option>
              <option value="combined">combined</option>
            </select>
          </Field>
        </div>
      </div>
      <Field label="Plain English">
        <textarea rows={2} value={form.plain} onChange={(e) => patch({ plain: e.target.value })} />
      </Field>
      <div className="form-2">
        <div>
          <Field label="Labels (comma-separated)">
            <input
              value={form.labels}
              onChange={(e) => patch({ labels: e.target.value })}
              placeholder="e.g. recruiter, cold-outreach"
            />
          </Field>
        </div>
        <div>
          <Field label="Label logic">
            <select value={form.logic} onChange={(e) => patch({ logic: e.target.value })}>
              <option value="any">any</option>
              <option value="all">all</option>
            </select>
          </Field>
        </div>
      </div>
      <div className="form-2">
        <div>
          <Field label="Field">
            <input
              value={form.field}
              onChange={(e) => patch({ field: e.target.value })}
              placeholder="e.g. amount_usd, sender_tier"
            />
          </Field>
        </div>
        <div>
          <Field label="Op">
            <select value={form.op} onChange={(e) => patch({ op: e.target.value })}>
              {RULE_OPS.map((op) => (
                <option key={op} value={op}>
                  {op}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </div>
      <Field label="Value">
        <input
          value={form.value}
          onChange={(e) => patch({ value: e.target.value })}
          placeholder="e.g. 150, routine_vendor"
        />
      </Field>
      <Field label="Decision">
        <select
          value={form.intervention}
          onChange={(e) =>
            patch({ intervention: e.target.value as StructuredForm["intervention"] })
          }
        >
          <option value="act">act</option>
          <option value="draft">draft</option>
          <option value="escalate">escalate</option>
        </select>
      </Field>
      <span className="muted">Actions</span>
      <ActionsChecklist selected={form.actions} onToggle={toggleAction} />
      <div className="stack">
        <button className="primary" onClick={save} disabled={saving}>
          {saving ? "Saving…" : "Save rule"}
        </button>
      </div>
      {isEdit && <SuggestBox ruleId={form.id} onLoad={loadRule} />}
      {status && <p className="muted">{status}</p>}
    </div>
  );
});

export const RuleModal = memo(function RuleModal({
  initial,
  emails,
  onClose,
  onSaved,
}: {
  initial: RuleDraft;
  emails: Email[];
  onClose: () => void;
  onSaved: (ruleId: string, ruleVersion: number) => void;
}) {
  const isEdit = Boolean(initial?.id && initial?.fromRuleset);
  const [tab, setTab] = useState<"plaintext" | "structured">(
    initial?.suggestOpen ? "structured" : "plaintext",
  );

  return (
    <ModalShell
      title={isEdit ? "Edit rule" : "New rule"}
      subtitle={
        isEdit
          ? String(initial.id)
          : "Write it in words — Ember structures it, the engine enforces it."
      }
      onClose={onClose}
    >
      <div className="modal-tabs">
        <button className={tab === "plaintext" ? "active" : ""} onClick={() => setTab("plaintext")}>
          Plain English
        </button>
        <button
          className={tab === "structured" ? "active" : ""}
          onClick={() => setTab("structured")}
        >
          Structured
        </button>
      </div>
      {tab === "plaintext" ? (
        <PlaintextTab
          emails={emails}
          initialText={initial?.plainEnglish || ""}
          initialExampleId={initial?.exampleEmailId || ""}
          onSaved={onSaved}
        />
      ) : (
        <StructuredTab initial={initial} isEdit={isEdit} onSaved={onSaved} />
      )}
    </ModalShell>
  );
});
