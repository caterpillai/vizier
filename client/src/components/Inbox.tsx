import { Fragment, memo } from "react";
import { askSummaryFor, maskSender } from "../utils";
import type { DecisionResult, Email } from "../types";
import { Badge, DECISION_FILTERS, EmptyState, FilterPills, Pager, SearchInput } from "./ui";

interface EmailRowProps {
  email: Email;
  result: DecisionResult | undefined;
  expanded: boolean;
  maskSenders: boolean;
  onToggle: () => void;
  onWriteRule: () => void;
  onRemove: () => void;
}

export const EmailRow = memo(function EmailRow({
  email,
  result,
  expanded,
  maskSenders,
  onToggle,
}: Omit<EmailRowProps, "onWriteRule" | "onRemove">) {
  const from = maskSenders ? maskSender(email.from) : email.from;
  return (
    <tr className="row" onClick={onToggle} aria-expanded={expanded}>
      <td className="email-cell">
        {email.url ? (
          <span>
            <a href={email.url} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()}>
              {email.subject}
            </a>
            <small>
              {from} · {email.id}
            </small>
          </span>
        ) : (
          <span>
            <strong>{email.subject}</strong>
            <small>
              {from} · {email.id}
            </small>
          </span>
        )}
      </td>
      <td className="ask">{askSummaryFor(email, result)}</td>
      <td>{result ? <Badge value={result.decision} /> : <span className="muted">pending</span>}</td>
      <td className="score">{result ? result.score.toFixed(2) : "—"}</td>
    </tr>
  );
});

export const EmailDetail = memo(function EmailDetail({
  email,
  result,
  maskSenders,
  onWriteRule,
  onRemove,
}: Pick<EmailRowProps, "email" | "result" | "maskSenders" | "onWriteRule" | "onRemove">) {
  return (
    <tr className="detail-row">
      <td colSpan={4}>
        <div className="detail-body">
          <dl className="detail-grid">
            <dt>Summary</dt>
            <dd>{result?.features?.summary || "—"}</dd>
            <dt>From</dt>
            <dd>{maskSenders ? maskSender(email.from) : email.from}</dd>
            <dt>Labels</dt>
            <dd>
              {(result?.features?.keywords || []).length > 0 ? (
                <span className="tags">
                  {(result?.features?.keywords || []).map((k) => (
                    <span key={k} className="tag">
                      {k}
                    </span>
                  ))}
                </span>
              ) : (
                "—"
              )}
            </dd>
            <dt>Body</dt>
            <dd>{email.body}</dd>
            {result && (
              <>
                <dt>Rules fired</dt>
                <dd>
                  {(result.breakdown.rulesFired || []).join(", ") ||
                    "No rule matched — score fallback"}
                </dd>
                <dt>Score</dt>
                <dd>{result.score.toFixed(2)} (fallback only when no rule matches)</dd>
                <dt>Actions</dt>
                <dd>{(result.actions || [result.action]).join(", ")}</dd>
                <dt>Why</dt>
                <dd>{result.explanation}</dd>
              </>
            )}
          </dl>
          <div className="detail-actions">
            <button className="small" onClick={onWriteRule}>
              Write a rule from this email
            </button>
            <button className="small ghost-danger" onClick={onRemove}>
              Remove
            </button>
          </div>
        </div>
      </td>
    </tr>
  );
});

interface InboxCardProps {
  emails: Email[];
  results: Record<string, DecisionResult>;
  query: string;
  onQueryChange: (q: string) => void;
  filter: string;
  onFilterChange: (f: string) => void;
  sortScore: "asc" | "desc" | null;
  onToggleSort: () => void;
  expandedId: string | null;
  onToggleRow: (id: string) => void;
  page: number;
  pageCount: number;
  onPrev: () => void;
  onNext: () => void;
  onWriteRule: (email: Email) => void;
  onRemove: (id: string) => void;
  maskSenders: boolean;
  onToggleMask: () => void;
}

export const InboxCard = memo(function InboxCard(props: InboxCardProps) {
  const {
    emails,
    results,
    query,
    onQueryChange,
    filter,
    onFilterChange,
    sortScore,
    onToggleSort,
    expandedId,
    onToggleRow,
    page,
    pageCount,
    onPrev,
    onNext,
    onWriteRule,
    onRemove,
    maskSenders,
    onToggleMask,
  } = props;

  return (
    <div className="card">
      <div className="toolbar">
        <SearchInput
          value={query}
          onChange={onQueryChange}
          placeholder="Search subject, sender, or ask…"
          label="Search emails"
        />
        <FilterPills options={DECISION_FILTERS} active={filter} onSelect={onFilterChange} />
        <button
          className="small"
          onClick={onToggleMask}
          title="Mask sender names and addresses for demos and screenshots"
          aria-pressed={maskSenders}
        >
          {maskSenders ? "Show senders" : "Mask senders"}
        </button>
      </div>
      {emails.length === 0 ? (
        <EmptyState
          title="No emails match"
          hint="Try a different search, or inject a test email below."
        />
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Email</th>
                <th>Ask</th>
                <th>Decision</th>
                <th className="sortable" onClick={onToggleSort}>
                  Score {sortScore === "desc" ? "↓" : sortScore === "asc" ? "↑" : ""}
                </th>
              </tr>
            </thead>
            <tbody>
              {emails.map((e) => {
                const r = results[e.id];
                const expanded = expandedId === e.id;
                return (
                  <Fragment key={e.id}>
                    <EmailRow
                      email={e}
                      result={r}
                      expanded={expanded}
                      maskSenders={maskSenders}
                      onToggle={() => onToggleRow(e.id)}
                    />
                    {expanded && (
                      <EmailDetail
                        email={e}
                        result={r}
                        maskSenders={maskSenders}
                        onWriteRule={() => onWriteRule(e)}
                        onRemove={() => onRemove(e.id)}
                      />
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        page={page}
        pageCount={pageCount}
        total={emails.length}
        onPrev={onPrev}
        onNext={onNext}
      />
    </div>
  );
});

export const InjectPanel = memo(function InjectPanel({
  from,
  subject,
  body,
  message,
  onFrom,
  onSubject,
  onBody,
  onSubmit,
}: {
  from: string;
  subject: string;
  body: string;
  message: string;
  onFrom: (v: string) => void;
  onSubject: (v: string) => void;
  onBody: (v: string) => void;
  onSubmit: () => void;
}) {
  return (
    <details className="inject card">
      <summary>Test the agent with a sample email</summary>
      <div className="inject-form">
        <div className="form-2">
          <div>
            <label>
              From
              <input value={from} onChange={(e) => onFrom(e.target.value)} />
            </label>
          </div>
          <div>
            <label>
              Subject
              <input value={subject} onChange={(e) => onSubject(e.target.value)} />
            </label>
          </div>
        </div>
        <label>
          Body
          <textarea rows={3} value={body} onChange={(e) => onBody(e.target.value)} />
        </label>
        <div className="stack">
          <button className="primary" onClick={onSubmit}>
            Classify email
          </button>
          {message && <span className="muted">{message}</span>}
        </div>
      </div>
    </details>
  );
});
