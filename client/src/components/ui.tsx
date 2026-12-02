import { memo, useEffect, type ReactNode } from "react";

export const Badge = memo(function Badge({ value }: { value: string }) {
  return (
    <span className={"badge " + value}>
      <i />
      {value}
    </span>
  );
});

export const Stat = memo(function Stat({
  value,
  label,
  onClick,
}: {
  value: number;
  label: string;
  onClick?: () => void;
}) {
  if (onClick) {
    return (
      <button className="stat clickable" onClick={onClick} aria-label={label + ": " + value}>
        <b>{value}</b>
        <span>{label}</span>
      </button>
    );
  }
  return (
    <div className="stat">
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
});

export const TopBar = memo(function TopBar({ model }: { model?: string }) {
  const label = model === "ember" ? "Ember · live" : model ? model + " · live" : "Live";
  const title = model === "ember" ? "muse-ember-1.0 via Meta Model API" : undefined;
  return (
    <div className="topbar">
      <img
        src="/images/Clerk_Logo_v1.webp"
        alt=""
        onError={(e) => {
          (e.target as HTMLImageElement).style.display = "none";
        }}
      />
      <div className="brand">
        <h1>Vizier</h1>
        <p>Rules decide. Ember only reads.</p>
      </div>
      <span className="spacer"></span>
      <span className="live" title={title}>
        <i />
        {label}
      </span>
    </div>
  );
});

export type TabId = "inbox" | "rules" | "traces";

export const Tabs = memo(function Tabs({
  tab,
  onChange,
}: {
  tab: TabId;
  onChange: (tab: TabId) => void;
}) {
  const tabs: TabId[] = ["inbox", "rules", "traces"];
  return (
    <div className="tabs" role="tablist" aria-label="Sections">
      {tabs.map((t) => (
        <button
          key={t}
          role="tab"
          aria-selected={tab === t}
          className={tab === t ? "active" : ""}
          onClick={() => onChange(t)}
        >
          {t[0].toUpperCase() + t.slice(1)}
        </button>
      ))}
    </div>
  );
});

export const Notice = memo(function Notice({
  text,
  onDismiss,
}: {
  text: string;
  onDismiss: () => void;
}) {
  if (!text) return null;
  return (
    <div className="notice">
      {text}
      <button className="small" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
});

export const EmptyState = memo(function EmptyState({
  title,
  hint,
}: {
  title: string;
  hint: string;
}) {
  return (
    <div className="empty">
      <h3>{title}</h3>
      <p>{hint}</p>
    </div>
  );
});

export const SearchInput = memo(function SearchInput({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <input
      type="search"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
    />
  );
});

export const DECISION_FILTERS = ["all", "act", "draft", "escalate"];

export const FilterPills = memo(function FilterPills({
  options,
  active,
  onSelect,
}: {
  options: string[];
  active: string;
  onSelect: (option: string) => void;
}) {
  return (
    <div className="pills">
      {options.map((f) => (
        <button key={f} className={active === f ? "active" : ""} onClick={() => onSelect(f)}>
          {f === "all" ? "All" : f[0].toUpperCase() + f.slice(1)}
        </button>
      ))}
    </div>
  );
});

export const Pager = memo(function Pager({
  page,
  pageCount,
  total,
  onPrev,
  onNext,
}: {
  page: number;
  pageCount: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <div className="pager">
      <button className="small" disabled={page === 0} onClick={onPrev}>
        ← Prev
      </button>
      <span>
        Page {page + 1} of {pageCount} · {total} emails
      </span>
      <button className="small" disabled={page + 1 >= pageCount} onClick={onNext}>
        Next →
      </button>
    </div>
  );
});

export const Field = memo(function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label>
      {label}
      {children}
    </label>
  );
});

export const ModalShell = memo(function ModalShell({
  title,
  subtitle,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {subtitle && <p className="sub">{subtitle}</p>}
        {children}
      </div>
    </div>
  );
});

export interface Flip {
  emailId: string;
  beforeDecision: string;
  afterDecision: string;
}

export const PreviewBlock = memo(function PreviewBlock({
  heading,
  detail,
  previewText,
  flips,
  actions,
}: {
  heading: string;
  detail: string;
  previewText?: string;
  flips?: Flip[];
  actions?: ReactNode;
}) {
  return (
    <div className="preview">
      <div>
        <strong>{heading}</strong> · {detail}
      </div>
      {previewText && <div className="muted">{previewText}</div>}
      {flips && flips.length > 0 && (
        <ul>
          {flips.map((f) => (
            <li key={f.emailId}>
              <strong>{f.emailId}</strong>: {f.beforeDecision} → {f.afterDecision}
            </li>
          ))}
        </ul>
      )}
      {actions && <div className="stack">{actions}</div>}
    </div>
  );
});
