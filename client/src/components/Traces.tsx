import { memo } from "react";
import type { DecisionResult, TraceFile } from "../types";
import { Badge } from "./ui";

export const TracesCard = memo(function TracesCard({
  results,
  files,
}: {
  results: DecisionResult[];
  files: TraceFile[];
}) {
  const totalSpend = results.reduce((sum, r) => sum + (r.spendUsd ?? 0), 0);
  return (
    <div className="card">
      <div className="section-head">
        <div>
          <h2>Decisions</h2>
          <p>Every decision, with the rules that fired</p>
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
              <tr key={r.emailId}>
                <td>
                  <code>{r.emailId}</code>
                </td>
                <td>
                  <Badge value={r.decision} />
                </td>
                <td className="muted">{(r.breakdown.rulesFired || []).join(", ") || "—"}</td>
                <td className="score">${(r.spendUsd ?? 0).toFixed(6)}</td>
              </tr>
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
