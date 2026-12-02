import { Fragment, memo, useState } from "react";
import { matchSummary } from "../utils";
import type { LabelEntry, Rule as RuleType } from "../types";
import { Badge, DECISION_FILTERS, EmptyState, FilterPills, SearchInput } from "./ui";

export const LabelSection = memo(function LabelSection({
  labels,
  onAdd,
  message,
}: {
  labels: LabelEntry[];
  onAdd: (id: string, description: string) => void;
  message: string;
}) {
  const [open, setOpen] = useState(true);
  const [adding, setAdding] = useState(false);
  const [id, setId] = useState("");
  const [description, setDescription] = useState("");

  function save() {
    if (!id.trim() || !description.trim()) return;
    onAdd(id.trim(), description.trim());
    setId("");
    setDescription("");
    setAdding(false);
  }

  return (
    <div className="card rules-card">
      <button
        className="collapse-head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="labels-table"
      >
        <span className="chevron" aria-hidden="true">
          {open ? "▾" : "▸"}
        </span>
        <span className="collapse-title">
          <h2>Labels</h2>
          <p>The vocabulary Ember classifies with</p>
        </span>
        <span className="spacer"></span>
        <span className="muted">{labels.length}</span>
      </button>
      {open && (
        <div id="labels-table">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Label</th>
                  <th>What it means</th>
                </tr>
              </thead>
              <tbody>
                {labels.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <code>{l.id}</code>
                    </td>
                    <td className="muted">{l.description}</td>
                  </tr>
                ))}
                {labels.length === 0 && (
                  <tr>
                    <td colSpan={2} className="muted">
                      No labels yet.
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>
                    {!adding ? (
                      <button className="small" onClick={() => setAdding(true)}>
                        + Add new label
                      </button>
                    ) : (
                      <div className="label-form-inline">
                        <div className="form-2">
                          <div>
                            <label>
                              Label id
                              <input
                                value={id}
                                onChange={(e) => setId(e.target.value)}
                                placeholder="kebab-case-label"
                              />
                            </label>
                          </div>
                          <div>
                            <label>
                              What it means
                              <input
                                value={description}
                                onChange={(e) => setDescription(e.target.value)}
                                placeholder="One sentence."
                              />
                            </label>
                          </div>
                        </div>
                        <div className="stack">
                          <button className="small primary" onClick={save}>
                            Save label
                          </button>
                          <button className="small" onClick={() => setAdding(false)}>
                            Cancel
                          </button>
                          {message && <span className="muted">{message}</span>}
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}
    </div>
  );
});

interface RuleMenuProps {
  rule: RuleType;
  canRollback: boolean;
  onEdit: () => void;
  onSuggest: () => void;
  onRollback: () => void;
  onToggle: () => void;
  onDelete: () => void;
}

const RuleMenu = memo(function RuleMenu(props: RuleMenuProps) {
  const { rule, canRollback, onEdit, onSuggest, onRollback, onToggle, onDelete } = props;
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <span className="menu-wrap" onClick={(e) => e.stopPropagation()}>
      <button
        className="small kebab"
        aria-label={"Actions for rule " + rule.id}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        ⋮
      </button>
      {open && (
        <>
          <div className="backdrop" onClick={close}></div>
          <div className="menu" role="menu">
            <button
              role="menuitem"
              onClick={() => {
                close();
                onEdit();
              }}
            >
              Edit
            </button>
            <button
              role="menuitem"
              onClick={() => {
                close();
                onSuggest();
              }}
            >
              Suggest a change
            </button>
            <button
              role="menuitem"
              disabled={!canRollback}
              onClick={() => {
                close();
                onRollback();
              }}
            >
              Rollback…
            </button>
            <button
              role="menuitem"
              disabled={Boolean(rule.invariant)}
              onClick={() => {
                close();
                onToggle();
              }}
            >
              {rule.enabled === false ? "Enable" : "Disable"}
            </button>
            <button
              role="menuitem"
              disabled={Boolean(rule.invariant)}
              onClick={() => {
                close();
                onDelete();
              }}
            >
              Delete
            </button>
          </div>
        </>
      )}
    </span>
  );
});

interface RuleRowProps {
  rule: RuleType;
  canRollback: boolean;
  savedVersions: number;
  expanded: boolean;
  onToggleExpand: (id: string) => void;
  onEdit: (rule: RuleType) => void;
  onSuggest: (rule: RuleType) => void;
  onRollback: (rule: RuleType) => void;
  onToggle: (rule: RuleType) => void;
  onDelete: (rule: RuleType) => void;
}

export const RuleRow = memo(function RuleRow(props: RuleRowProps) {
  const {
    rule,
    canRollback,
    savedVersions,
    expanded,
    onToggleExpand,
    onEdit,
    onSuggest,
    onRollback,
    onToggle,
    onDelete,
  } = props;
  return (
    <>
      <tr
        className={"row" + (rule.enabled === false ? " rule-row-disabled" : "")}
        onClick={() => onToggleExpand(rule.id)}
        aria-expanded={expanded}
      >
        <td>
          <div className="rule-title">
            <code>{rule.id}</code>
            {rule.invariant ? " ★" : ""}
          </div>
          <div className="rule-sub">{rule.plainEnglish}</div>
        </td>
        <td>
          <Badge value={rule.effect.intervention} />
        </td>
        <td className={"status" + (rule.enabled === false ? " off" : "")}>
          {rule.invariant ? "invariant" : rule.enabled === false ? "off" : "on"}
        </td>
        <td>
          <RuleMenu
            rule={rule}
            canRollback={canRollback}
            onEdit={() => onEdit(rule)}
            onSuggest={() => onSuggest(rule)}
            onRollback={() => onRollback(rule)}
            onToggle={() => onToggle(rule)}
            onDelete={() => onDelete(rule)}
          />
        </td>
      </tr>
      {expanded && (
        <tr className="detail-row">
          <td colSpan={4}>
            <div className="detail-body">
              <dl className="detail-grid">
                <dt>Match</dt>
                <dd>
                  <code>{matchSummary(rule.match)}</code> → {(rule.effect.actions || []).join(", ")}
                </dd>
                <dt>Version</dt>
                <dd>
                  v{rule.version ?? 1}
                  {savedVersions > 0 &&
                    ` · ${savedVersions} saved version${savedVersions === 1 ? "" : "s"} available for rollback`}
                </dd>
              </dl>
            </div>
          </td>
        </tr>
      )}
    </>
  );
});

interface RulesCardProps extends Omit<
  RuleRowProps,
  "rule" | "canRollback" | "savedVersions" | "expanded" | "onToggleExpand"
> {
  rules: RuleType[];
  history: Record<string, number[]>;
  query: string;
  onQueryChange: (q: string) => void;
  onAdd: () => void;
}

export const RulesCard = memo(function RulesCard(props: RulesCardProps) {
  const { rules, history, query, onQueryChange, onAdd, ...rowHandlers } = props;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [decision, setDecision] = useState("all");
  const q = query.trim().toLowerCase();
  const visible = rules.filter((r) => {
    if (decision !== "all" && r.effect.intervention !== decision) return false;
    if (!q) return true;
    return (r.id + " " + r.plainEnglish + " " + r.effect.intervention).toLowerCase().includes(q);
  });

  return (
    <div className="card">
      <div className="section-head">
        <div>
          <h2>Rules</h2>
          <p>Each rule versioned separately · {rules.length} rules · click a row for details</p>
        </div>
        <span className="spacer"></span>
        <button className="small primary" onClick={onAdd}>
          Add rule
        </button>
      </div>
      <div className="toolbar">
        <SearchInput
          value={query}
          onChange={onQueryChange}
          placeholder="Filter rules…"
          label="Filter rules"
        />
        <FilterPills options={DECISION_FILTERS} active={decision} onSelect={setDecision} />
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Rule</th>
              <th>Decision</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <Fragment key={r.id}>
                <RuleRow
                  rule={r}
                  canRollback={(history[r.id] || []).length > 0}
                  savedVersions={(history[r.id] || []).length}
                  expanded={expandedId === r.id}
                  onToggleExpand={(id) => setExpandedId((prev) => (prev === id ? null : id))}
                  {...rowHandlers}
                />
              </Fragment>
            ))}
            {visible.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  No rules match.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
});

export function RulesTab(
  props: RulesCardProps & {
    labels: LabelEntry[];
    labelMessage: string;
    onAddLabel: (id: string, description: string) => void;
  },
) {
  const { labels, labelMessage, onAddLabel, ...cardProps } = props;
  if (cardProps.rules.length === 0 && labels.length === 0) {
    return (
      <EmptyState title="No rules yet" hint="Add your first rule to start governing the inbox." />
    );
  }
  return (
    <div>
      <RulesCard {...cardProps} />
      <LabelSection labels={labels} onAdd={onAddLabel} message={labelMessage} />
    </div>
  );
}
