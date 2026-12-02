/**
 * Required environment — fail fast, with a clear message.
 *
 * MODEL_API_KEY is always required. Gmail credentials are required
 * ONLY when GMAIL_POLL_ENABLED=true: then EITHER a long-lived
 * refresh-token set (GMAIL_REFRESH_TOKEN + GMAIL_CLIENT_ID +
 * GMAIL_CLIENT_SECRET — preferred, it mints fresh access tokens for
 * days) OR a plain GMAIL_ACCESS_TOKEN (lasts ~1 hour, fine for a quick
 * run) must be set. When polling is off, the server runs on the 23
 * synthetic emails and needs no Google Cloud setup at all. GMAIL_LABEL
 * defaults to "vizier" and is not required. There is no offline
 * fallback: without a key a local run or eval cannot do anything real,
 * so it must fail here — loudly, naming exactly what is missing —
 * instead of silently running on made-up results. Only the unit tests
 * work without a key (they use the test-only helpers in src/ember.ts
 * and src/rules/extract.ts, never a live server or eval).
 *
 * This also loads .env (Node built-in, no dotenv dependency) the first
 * time it is called, so a key in .env is visible to eval scripts run
 * from the command line, not just to the server.
 */
export function requireEnv(env: NodeJS.ProcessEnv = process.env): void {
  try {
    process.loadEnvFile();
  } catch {
    // No .env file — the shell environment is the only source.
  }
  const missing: string[] = [];
  if (!env.MODEL_API_KEY) missing.push("MODEL_API_KEY");
  if (env.GMAIL_POLL_ENABLED === "true") {
    const hasRefresh =
      Boolean(env.GMAIL_REFRESH_TOKEN) &&
      Boolean(env.GMAIL_CLIENT_ID) &&
      Boolean(env.GMAIL_CLIENT_SECRET);
    const hasAccessToken = Boolean(env.GMAIL_ACCESS_TOKEN);
    if (!hasRefresh && !hasAccessToken) {
      missing.push(
        "Gmail credentials (polling is on) — either GMAIL_ACCESS_TOKEN, or all three of GMAIL_REFRESH_TOKEN + GMAIL_CLIENT_ID + GMAIL_CLIENT_SECRET",
      );
    }
  }
  if (missing.length) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join("; ")}. ` +
        `Copy .env.example to .env and fill them in (see README.md "Getting Started"). ` +
        `GMAIL_LABEL defaults to "vizier" if unset.`,
    );
  }
}
