import test from "node:test";
import assert from "node:assert/strict";
import { getAccessToken, gmailConfigFromEnv, type GmailConfig } from "../src/gmail.js";
import { requireEnv } from "../src/env.js";

function config(partial: Partial<GmailConfig> = {}): GmailConfig {
  return {
    enabled: true,
    label: "vizier",
    accessToken: null,
    refreshToken: null,
    clientId: null,
    clientSecret: null,
    query: "label:vizier",
    ...partial,
  };
}

test("gmail: config defaults the label to vizier and reads refresh fields", () => {
  const c = gmailConfigFromEnv({
    GMAIL_REFRESH_TOKEN: "refresh-1",
    GMAIL_CLIENT_ID: "id-1",
    GMAIL_CLIENT_SECRET: "secret-1",
  });
  assert.equal(c.label, "vizier");
  assert.equal(c.refreshToken, "refresh-1");
  assert.equal(c.clientId, "id-1");
  assert.equal(c.clientSecret, "secret-1");
  assert.equal(c.accessToken, null);
  assert.equal(c.enabled, false);
});

test("gmail: getAccessToken falls back to a plain access token", async () => {
  assert.equal(await getAccessToken(config({ accessToken: "access-1" })), "access-1");
  assert.equal(await getAccessToken(config()), null);
});

test("gmail: getAccessToken mints from a refresh token and caches it", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return {
      ok: true,
      json: async () => ({ access_token: "minted-1", expires_in: 3600 }),
    } as Response;
  }) as typeof fetch;
  try {
    const c = config({
      refreshToken: "refresh-1",
      clientId: "id-1",
      clientSecret: "secret-1",
    });
    assert.equal(await getAccessToken(c), "minted-1");
    // Second call reuses the cache — no second token request.
    assert.equal(await getAccessToken(c), "minted-1");
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("gmail: getAccessToken returns null when the refresh grant fails", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => ({ ok: false, status: 400 }) as Response) as typeof fetch;
  try {
    // A fresh refresh token (not the cached one from the previous test)
    // so the grant is actually attempted.
    const c = config({
      refreshToken: "refresh-other",
      clientId: "id-1",
      clientSecret: "secret-1",
    });
    assert.equal(await getAccessToken(c), null);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("env: requireEnv passes with a key + either Gmail credential form (polling on)", () => {
  requireEnv({
    MODEL_API_KEY: "k",
    GMAIL_POLL_ENABLED: "true",
    GMAIL_ACCESS_TOKEN: "access-1",
  } as NodeJS.ProcessEnv);
  requireEnv({
    MODEL_API_KEY: "k",
    GMAIL_POLL_ENABLED: "true",
    GMAIL_REFRESH_TOKEN: "r",
    GMAIL_CLIENT_ID: "id",
    GMAIL_CLIENT_SECRET: "s",
  } as NodeJS.ProcessEnv);
});

test("env: requireEnv passes with a key alone when polling is off", () => {
  requireEnv({ MODEL_API_KEY: "k" } as NodeJS.ProcessEnv);
  requireEnv({ MODEL_API_KEY: "k", GMAIL_POLL_ENABLED: "false" } as NodeJS.ProcessEnv);
});

test("env: requireEnv names what is missing", () => {
  assert.throws(() => requireEnv({} as NodeJS.ProcessEnv), /MODEL_API_KEY/);
  assert.throws(
    () => requireEnv({ MODEL_API_KEY: "k", GMAIL_POLL_ENABLED: "true" } as NodeJS.ProcessEnv),
    /Gmail credentials/,
  );
  assert.throws(
    () =>
      requireEnv({
        MODEL_API_KEY: "k",
        GMAIL_POLL_ENABLED: "true",
        GMAIL_REFRESH_TOKEN: "r",
        GMAIL_CLIENT_ID: "id",
      } as NodeJS.ProcessEnv),
    /Gmail credentials/,
  );
});
