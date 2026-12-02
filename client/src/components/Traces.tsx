import { Fragment, memo, useState } from "react";
import type { DecisionResult, TraceFile } from "../types";
import { Badge } from "./ui";

const TraceRow = memo(function TraceRow({
  result,
  expanded,
  onToggle,
}: {
  result: DecisionResult;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <>
      <tr className="row" onClick={onToggle} aria-expanded={expanded}>
        <td>
          <code>{result.emailId}</code>
        </td>
        <td>
          <Badge value={result.decision} />
        </td>
        <td className="muted">{(result.breakdown.rulesFired || []).join(", ") || "—"}</td>
        <td className="score">${(result.spendUsd ?? 0).toFixed(6)}</td>
      </tr>
      {expanded && (
        <tr className="detail-row">
          <td colSpan={4}>
            <div className="detail-body">
              <dl className="detail-grid">
                <dt>Summary</dt>
                <dd>{result.features?.summary || "—"}</dd>
                <dt>Why</dt>
                <dd>{result.explanation || "—"}</dd>
                <dt>Score</dt>
                <dd>
                  {result.score.toFixed(2)} (urgency {result.breakdown.urgency.toFixed(2)} · sender{" "}
                  {result.breakdown.sender.toFixed(2)} · amount/deadline{" "}
                  {result.breakdown.amountDeadline.toFixed(2)})
                </dd>
                <dt>Actions</dt>
                <dd>{(result.actions || [result.action]).join(", ")}</dd>
                <dt>Tool</dt>
                <dd>{result.simulatedTool || "—"}</dd>
                <dt>Cost</dt>
                <dd>
                  {result.tokenUsage.input +
                    result.tokenUsage.cachedInput +
                    result.tokenUsage.output}{" "}
                  tokens · ${(result.spendUsd ?? 0).toFixed(6)} · {result.source} · ruleset v
                  {result.rulesetVersion}
                </dd>
              </dl>
            </div>
          </td>
        </tr>
      )}
    </>
  );
});

export const TracesCard = memo(function TracesCard({
  results,
  files,
}: {
  results: DecisionResult[];
  files: TraceFile[];
}) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const totalSpend = results.reduce((sum, r) => sum + (r.spendUsd ?? 0), 0);
  return (
    <div className="card">
      <div className="section-head">
        <div>
          <h2>Decisions</h2>
          <p>Every decision, with the rules that fired · click a row for the trace</p>
        </div>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Decision</th>
              <th>Rules fired</th>
              <th>Spend</th>
            </tr>
          </thead>
          <tbody>
            {results.map((r) => (
              <Fragment key={r.emailId}>
                <TraceRow
                  result={r}
                  expanded={expandedId === r.emailId}
                  onToggle={() => setExpandedId((prev) => (prev === r.emailId ? null : r.emailId))}
                />
              </Fragment>
            ))}
            {results.length === 0 && (
              <tr>
                <td colSpan={4} className="muted">
                  No decisions yet.
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={3} className="total-label">
                Total spend
              </td>
              <td className="score">${totalSpend.toFixed(6)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div className="section-head">
        <div>
          <h2>Trace files</h2>
        </div>
      </div>
      {files.length > 0 ? (
        <ul className="trace-list">
          {files.map((f) => (
            <li key={f.name}>
              <a href={f.url} target="_blank" rel="noopener">
                {f.name}
              </a>{" "}
              <span className="muted">— {f.size} bytes</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted trace-empty">No trace files yet.</p>
      )}
    </div>
  );
});
