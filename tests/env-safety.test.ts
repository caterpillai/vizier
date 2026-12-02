import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Secrets lockdown. `.env` holds the Meta Model API key and Gmail OAuth
// credentials, and no agent — human or automated — should ever read it.
// These tests enforce the guardrails around it so a careless edit cannot
// quietly undo them: .env stays gitignored, .env.example stays a schema
// with placeholders only, and no source line logs an env value.

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

test("env safety: .env and other runtime state are gitignored", () => {
  const gitignore = readFileSync(path.join(root, ".gitignore"), "utf8");
  for (const entry of [
    ".env",
    "traces/*.jsonl",
    "data/rules.json",
    "data/labels.json",
    "data/contacts.json",
    "data/gmail-inbox.json",
    "data/rule-history.json",
  ]) {
    assert.ok(
      gitignore.split("\n").some((line) => line.trim() === entry),
      `.gitignore must list ${entry} — if this fails after copying from the zip, your .gitignore is stale (it is a dotfile, so hand copies skip it): copy the .gitignore from the latest zip`,
    );
  }
});

test("env safety: .env.example holds placeholders only, never a real secret", () => {
  const example = readFileSync(path.join(root, ".env.example"), "utf8");
  const lines = example.split("\n").filter((l) => /^[A-Z_]+=/.test(l));
  assert.ok(lines.length > 0, ".env.example must document the keys");
  for (const line of lines) {
    const value = line.split("=").slice(1).join("=").trim();
    // Allowed: empty, placeholders, and the documented non-secret defaults.
    assert.ok(
      value === "" ||
        value.startsWith("<") ||
        ["false", "true", "3000", "email-01", "vizier", "colleague"].includes(value),
      `.env.example must not carry a real value: ${line}`,
    );
    assert.doesNotMatch(line, /LLM_[A-Za-z0-9]/, "no real API key in .env.example");
  }
});

test("env safety: no source line logs an env value", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)],
    );
  const srcFiles = walk(path.join(root, "src")).filter((f) => f.endsWith(".ts"));
  for (const file of srcFiles) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      if (/console\.(log|error|warn)\(/.test(line)) {
        assert.doesNotMatch(
          line,
          /process\.env\./,
          `${path.basename(file)} must never log an env value: ${line.trim()}`,
        );
      }
    }
  }
});
