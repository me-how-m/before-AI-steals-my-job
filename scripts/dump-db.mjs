#!/usr/bin/env node
/**
 * dump-db.mjs — full local backup of the Turso database.
 *
 * Dumps every row of notes, feedback and rate_limits to JSON files in
 * backups/YYYY-MM-DD/ (gitignored). Blobs are stored as base64 with a
 * {"__blob_base64": …} marker so the dump is lossless and restorable.
 *
 * Usage (from before-AI-steals-my-job/):
 *   node scripts/dump-db.mjs                   # token from ../.env.local TURSO_AUTH_TOKEN
 *   node scripts/dump-db.mjs --token-file <p>  # token read from a file (e.g. a short-lived
 *                                              # read-only token outside the project tree)
 *
 * A read-only token is enough; prefer one for backups.
 */
import { createClient } from "@libsql/client";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "..");

const DB_URL =
  process.env.TURSO_DATABASE_URL ||
  "libsql://before-ai-steals-my-job-beta-mmonit-beforeidie.aws-eu-west-1.turso.io";

function tokenFromEnvLocal() {
  // .env.local lives one level above the app folder; keys may have a
  // trailing space before "=" so parse by first "=" and trim the key.
  const p = path.resolve(projectRoot, "..", ".env.local");
  const lines = fs.readFileSync(p, "utf8").split("\n");
  for (const line of lines) {
    const i = line.indexOf("=");
    if (i > 0 && line.slice(0, i).trim() === "TURSO_AUTH_TOKEN") {
      return line.slice(i + 1).trim();
    }
  }
  throw new Error("TURSO_AUTH_TOKEN not found in .env.local");
}

const argIdx = process.argv.indexOf("--token-file");
const authToken =
  argIdx > -1
    ? fs.readFileSync(process.argv[argIdx + 1], "utf8").trim()
    : tokenFromEnvLocal();

// Refuse to run with an expired token — fail loudly, not with auth noise.
{
  const payload = JSON.parse(
    Buffer.from(authToken.split(".")[1], "base64url").toString()
  );
  if (payload.exp && payload.exp * 1000 < Date.now()) {
    console.error(
      `Token expired ${new Date(payload.exp * 1000).toISOString()} — mint a fresh one first.`
    );
    process.exit(1);
  }
}

const db = createClient({ url: DB_URL, authToken });

function jsonSafe(v) {
  if (v instanceof ArrayBuffer) v = new Uint8Array(v);
  if (v instanceof Uint8Array)
    return { __blob_base64: Buffer.from(v).toString("base64") };
  if (typeof v === "bigint") return Number(v);
  return v;
}

const day = new Date().toISOString().slice(0, 10);
const outDir = path.join(projectRoot, "backups", day);
fs.mkdirSync(outDir, { recursive: true });

const TABLES = ["notes", "feedback", "rate_limits"];
const summary = {};

for (const table of TABLES) {
  const res = await db.execute(`SELECT * FROM ${table}`);
  const rows = res.rows.map((row) => {
    const obj = {};
    for (const col of res.columns) obj[col] = jsonSafe(row[col]);
    return obj;
  });
  const file = path.join(outDir, `${table}.json`);
  fs.writeFileSync(file, JSON.stringify(rows, null, 2));
  summary[table] = rows.length;
  console.log(`${table}: ${rows.length} rows -> ${file}`);
}

// Also keep the schema next to the data so a restore needs nothing else.
const schema = await db.execute(
  "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL"
);
fs.writeFileSync(
  path.join(outDir, "schema.sql"),
  schema.rows.map((r) => r.sql + ";").join("\n\n") + "\n"
);
console.log(`schema: ${schema.rows.length} statements -> ${path.join(outDir, "schema.sql")}`);

// Human-readable proof: counts + the human notes.
const counts = await db.execute(`
  SELECT COUNT(*) AS total,
         SUM(CASE WHEN author = '200-AI-entries' THEN 1 ELSE 0 END) AS ai,
         SUM(CASE WHEN status = 'visible' THEN 1 ELSE 0 END) AS visible
  FROM notes
`);
const humans = await db.execute(`
  SELECT id, text, author, created_at, plus_total, status
  FROM notes
  WHERE author IS NULL OR author != '200-AI-entries'
  ORDER BY created_at ASC
`);
console.log("\n--- notes counts ---");
console.log(JSON.stringify(counts.rows[0]));
console.log("\n--- human notes ---");
for (const n of humans.rows) {
  console.log(
    `[${new Date(Number(n.created_at) * 1000).toISOString()}] id=${n.id} status=${n.status} plus=${n.plus_total} author=${n.author ?? "(anonymous)"}\n  "${n.text}"`
  );
}
db.close();
