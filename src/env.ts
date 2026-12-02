/**
 * Loads the required and optional variables from a .env file.
 * See `env.example` for a list of all variables.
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
