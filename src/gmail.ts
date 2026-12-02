import type { Email } from "./types.js";
import { DEFAULT_CONTACTS, lookupSenderTier, type SenderDirectory } from "./contacts.js";

/**
 * Gmail poller — label-filtered, read-only.
 *
 * Design:
 *  - Label-filtered: it only ever lists mail carrying GMAIL_LABEL
 *    (default "vizier"). A Gmail filter applies that label to demo
 *    mail only. The agent never scans the whole inbox.
 *  - Read-only: it uses the gmail.readonly scope only. No gmail.modify,
 *    no gmail.send — the agent cannot send, archive, or label real mail.
 *    All "actions" in this project are simulated.
 *  - Polling, not Pub/Sub: it calls users.messages.list (with q / labelIds)
 *    then users.messages.get per message, on a timer. Pub/Sub (users.watch)
 *    needs a GCP topic, a grant to gmail-api-push@system.gserviceaccount.com,
 *    and a watch that expires every 7 days — too much infra for a demo.
 *  - Auth: OAuth, read-only. An access token lasts ~1 hour, so for a
 *    demo that spans days the server mints fresh access tokens from a
 *    refresh token (GMAIL_REFRESH_TOKEN + GMAIL_CLIENT_ID +
 *    GMAIL_CLIENT_SECRET) — see getAccessToken() below. A plain
 *    GMAIL_ACCESS_TOKEN still works as a fallback for a quick run.
 *    An OAuth app in Testing mode needs no verification for the owner's
 *    own account (add yourself as a test user), and its refresh tokens
 *    last 7 days — enough to cover the demo. Re-authenticate if you
 *    see `invalid_grant` near demo day.
 *  - The server calls pollGmail() at startup when GMAIL_POLL_ENABLED=true.
 *    With no token it returns [] — it never contacts Gmail, and it never
 *    fails the app.
 */

export interface GmailConfig {
  enabled: boolean;
  label: string;
  accessToken: string | null;
  /** Long-lived OAuth refresh token (preferred — mints fresh access tokens). */
  refreshToken: string | null;
  /** OAuth client id / secret for the refresh-token grant. */
  clientId: string | null;
  clientSecret: string | null;
  /** Gmail search query, e.g. "label:vizier newer_than:7d" */
  query: string;
}

export function gmailConfigFromEnv(env: NodeJS.ProcessEnv): GmailConfig {
  const label = env.GMAIL_LABEL ?? "vizier";
  return {
    enabled: env.GMAIL_POLL_ENABLED === "true",
    label,
    accessToken: env.GMAIL_ACCESS_TOKEN ?? null,
    refreshToken: env.GMAIL_REFRESH_TOKEN ?? null,
    clientId: env.GMAIL_CLIENT_ID ?? null,
    clientSecret: env.GMAIL_CLIENT_SECRET ?? null,
    query: `label:${label}`,
  };
}

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1";
const OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";

// In-memory cache for the minted access token: the token itself, the
// refresh token it was minted from, and the epoch ms at which it stops
// being usable (a 60s safety margin before the expiry Google reports).
// Never written to disk.
let cachedAccessToken: { token: string; refreshToken: string; expiresAtMs: number } | null = null;

/** Resolve a usable access token for this config, or null if none is
 *  available. When a refresh token + client id/secret are set, mint a
 *  fresh access token from Google's token endpoint (grant_type=
 *  refresh_token) and cache it until shortly before it expires, so a
 *  poll an hour later reuses the cache instead of minting again.
 *  Otherwise fall back to GMAIL_ACCESS_TOKEN as-is. Returns null (and
 *  logs) when minting fails — the caller treats that as "no mail". */
export async function getAccessToken(config: GmailConfig): Promise<string | null> {
  if (config.refreshToken && config.clientId && config.clientSecret) {
    if (
      cachedAccessToken &&
      cachedAccessToken.refreshToken === config.refreshToken &&
      Date.now() < cachedAccessToken.expiresAtMs
    ) {
      return cachedAccessToken.token;
    }
    try {
      const res = await fetch(OAUTH_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: config.refreshToken,
          client_id: config.clientId,
          client_secret: config.clientSecret,
        }),
      });
      if (!res.ok) {
        console.error(`[gmail] refresh-token grant failed: ${res.status}`);
        return null;
      }
      const data = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!data.access_token) {
        console.error("[gmail] refresh-token grant returned no access_token");
        return null;
      }
      const expiresInMs = (typeof data.expires_in === "number" ? data.expires_in : 3600) * 1000;
      cachedAccessToken = {
        token: data.access_token,
        refreshToken: config.refreshToken,
        expiresAtMs: Date.now() + Math.max(0, expiresInMs - 60_000),
      };
      return cachedAccessToken.token;
    } catch (err) {
      console.error("[gmail] refresh-token grant failed", err);
      return null;
    }
  }
  return config.accessToken;
}

/** Poll Gmail for new demo-labelled mail. Returns [] when not configured.
 *  Never throws on a Gmail error — it logs and returns [] so a Gmail outage
 *  cannot take down the demo.
 *
 *  The sender tier for each message is resolved through the sender
 *  directory (data/contacts.json) — exact address, then domain, then
 *  "unknown_external". It is NOT inferred from the body, and it is NOT
 *  defaulted blindly: an address the user has listed as e.g. vip keeps
 *  that tier; everyone else is unknown until the user adds them. */
export async function pollGmail(
  config: GmailConfig,
  contacts: SenderDirectory = DEFAULT_CONTACTS,
): Promise<Email[]> {
  if (!config.enabled) return [];
  const accessToken = await getAccessToken(config);
  if (!accessToken) return [];
  try {
    const listUrl = new URL(`${GMAIL_API}/users/me/messages`);
    listUrl.searchParams.set("q", config.query);
    listUrl.searchParams.set("maxResults", "10");
    const listRes = await fetch(listUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!listRes.ok) {
      console.error(`[gmail] list failed: ${listRes.status}`);
      return [];
    }
    const list = (await listRes.json()) as { messages?: { id: string }[] };
    const out: Email[] = [];
    for (const m of list.messages ?? []) {
      const res = await fetch(`${GMAIL_API}/users/me/messages/${m.id}?format=full`, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) continue;
      const msg = (await res.json()) as {
        payload?: { headers?: { name: string; value: string }[]; body?: { data?: string } };
        snippet?: string;
      };
      const headers = new Map(
        (msg.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value]),
      );
      const from = headers.get("from") ?? "unknown";
      out.push({
        id: `GMAIL-${m.id}`,
        from,
        subject: headers.get("subject") ?? "(no subject)",
        body: msg.snippet ?? "",
        // Link out to the message in Gmail — the Inbox title links here.
        url: `https://mail.google.com/mail/u/0/#inbox/${m.id}`,
        urgency: "medium",
        sender_tier: lookupSenderTier(from, contacts),
        amount_usd: null,
        deadline: null,
        source: "gmail",
      });
    }
    return out;
  } catch (err) {
    console.error("[gmail] poll failed", err);
    return [];
  }
}
