import { memo, useState } from "react";
import { apiMessage, apiPost } from "../api";
import { ModalShell } from "./ui";

export const RollbackModal = memo(function RollbackModal({
  ruleId,
  versions,
  onClose,
  onDone,
}: {
  ruleId: string;
  versions: number[];
  onClose: () => void;
  onDone: (ruleId: string, ruleVersion: number) => void;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function doRollback(version: number) {
    setBusy(true);
    const out = await apiPost<{ ruleId: string; ruleVersion: number }>(
      "/api/rules/" + encodeURIComponent(ruleId) + "/rollback/" + version,
      {},
    );
    setBusy(false);
    if (out.status !== 200) {
      setMessage("Could not roll back: " + apiMessage(out, String(out.status)));
      return;
    }
    onDone(out.data.ruleId, out.data.ruleVersion);
  }

  return (
    <ModalShell
      title={"Roll back " + ruleId}
      subtitle="Restores a saved version as a new version — history is kept."
      onClose={onClose}
    >
      {versions.length === 0 && <p className="muted">No saved versions yet.</p>}
      <div className="stack">
        {versions.map((v) => (
          <button key={v} disabled={busy} onClick={() => doRollback(v)}>
            Restore v{v}
          </button>
        ))}
      </div>
      {message && <p className="muted">{message}</p>}
      <div className="stack">
        <button onClick={onClose}>Cancel</button>
      </div>
    </ModalShell>
  );
});
