import { readFile, writeFile } from "node:fs/promises";
import type { Email } from "./types.js";
import { DEFAULT_CONTACTS, lookupSenderTier, type SenderDirectory } from "./contacts.js";

export type { Email };

export interface InboxFile {
  name: string;
  coverage?: string[];
  emails: Email[];
  label_counts?: Record<string, number>;
}

/** Load a synthetic inbox JSON file (the eval fixture). No real mail here. */
export async function loadInbox(filePath: string): Promise<InboxFile> {
  const text = await readFile(filePath, "utf8");
  return JSON.parse(text) as InboxFile;
}

export interface GmailInboxFile {
  emails: Email[];
}

/** Load the persisted Gmail inbox (data/gmail-inbox.json), or [] when
 *  there is no file yet. This is mail pulled from the owner's own Gmail —
 *  demo mail created for this purpose — kept across restarts so a poll result
 *  is not lost when the server stops. Gitignored (see .gitignore). */
export async function loadGmailInbox(filePath: string): Promise<Email[]> {
  try {
    const text = await readFile(filePath, "utf8");
    const parsed = JSON.parse(text) as GmailInboxFile;
    return Array.isArray(parsed.emails) ? parsed.emails : [];
  } catch {
    return [];
  }
}

/** Persist the full Gmail inbox list (dedupe by id first). Overwrites
 *  the file — the caller passes the complete merged list. */
export async function saveGmailInbox(filePath: string, emails: Email[]): Promise<void> {
  const seen = new Set<string>();
  const deduped = emails.filter((e) => {
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    return true;
  });
  await writeFile(filePath, JSON.stringify({ emails: deduped }, null, 2) + "\n", "utf8");
}

/**
 * Normalise an injected email from the UI / API into an Email record.
 * Injected mail is synthetic by definition in this demo — it is typed or
 * pasted in by the user, never pulled from a real mailbox.
 *
 * The sender tier comes from the sender DIRECTORY (exact address, then
 * domain, then "unknown_external") — deterministic code, never from the
 * email body. An earlier version inferred a tier from body keywords
 * ("legal", a northwind domain); that is removed on purpose: a body
 * claim ("I am the COO") must never become a tier, and a tier must
 * never be guessed from text an attacker can write.
 */
export function makeInjectedEmail(
  input: {
    from: string;
    subject: string;
    body: string;
    amount_usd?: number | null;
    deadline?: string | null;
    attachments?: Email["attachments"];
  },
  contacts: SenderDirectory = DEFAULT_CONTACTS,
): Email {
  const text = `${input.subject}\n${input.body}`.toLowerCase();
  const urgency = /urgent|asap|immediately|outage|within the hour/.test(text)
    ? "high"
    : /please|review|question|move|schedule/.test(text)
      ? "medium"
      : "low";
  return {
    id: `TEST-${Date.now().toString(36)}`,
    from: input.from,
    subject: input.subject,
    body: input.body,
    urgency,
    sender_tier: lookupSenderTier(input.from, contacts),
    amount_usd: input.amount_usd ?? null,
    deadline: input.deadline ?? null,
    attachments: input.attachments ?? [],
    source: "injected",
  };
}
