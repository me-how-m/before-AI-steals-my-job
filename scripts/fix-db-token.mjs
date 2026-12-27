#!/usr/bin/env node
// Completes the DB-token rotation after a fresh token is placed in the root
// .env.local (TURSO_AUTH_TOKEN line). Steps:
//   1. decode + sanity-check the token (not expired / never-expiring)
//   2. query the live DB with it — prints the REAL counts (proves data intact)
//   3. swap the Vercel production env var
//   4. redeploy production and verify /api/wall serves real data again
// No secrets are printed or stored anywhere outside .env.local / Vercel.
// Run from before-AI-steals-my-job/:  node scripts/fix-db-token.mjs

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createClient } from '@libsql/client';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const envPath = path.join(root, '.env.local');

function getEnvVal(content, key) {
  for (const line of content.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0 && line.slice(0, i).trim() === key) return line.slice(i + 1).trim();
  }
  return null;
}

const env = fs.readFileSync(envPath, 'utf8');
const token = getEnvVal(env, 'TURSO_AUTH_TOKEN');
const url = 'libsql://before-ai-steals-my-job-beta-mmonit-beforeidie.aws-eu-west-1.turso.io';
if (!token) { console.error('no TURSO_AUTH_TOKEN in .env.local'); process.exit(1); }

// 1. sanity-check expiry
const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
const exp = payload.exp ? new Date(payload.exp * 1000) : null;
if (exp && exp < new Date()) {
  console.error(`token EXPIRED ${exp.toISOString()} — paste a fresh one first`);
  process.exit(1);
}
console.log('token exp:', exp ? exp.toISOString() : 'never ✓');

// 2. prove the data is there
const db = createClient({ url, authToken: token });
const counts = await db.execute(`
  SELECT COUNT(*) AS total,
         SUM(CASE WHEN author = '200-AI-entries' THEN 1 ELSE 0 END) AS ai,
         SUM(CASE WHEN status = 'visible' THEN 1 ELSE 0 END) AS visible
  FROM notes`);
const recent = await db.execute(
  `SELECT substr(text, 1, 40) AS t, created_at FROM notes
   WHERE author != '200-AI-entries' ORDER BY created_at DESC LIMIT 3`);
const c = counts.rows[0];
console.log(`DB ALIVE ✓  total=${c.total}  ai=${c.ai}  human=${c.total - c.ai}  visible=${c.visible}`);
console.log('latest human notes:', JSON.stringify(recent.rows, null, 1));

// 3. swap the Vercel production env var
const cwd = path.resolve(here, '..');
execSync('vercel env rm TURSO_AUTH_TOKEN production -y', { cwd, stdio: 'inherit' });
execSync('vercel env add TURSO_AUTH_TOKEN production', { cwd, input: token, stdio: ['pipe', 'inherit', 'inherit'] });

// 4. redeploy (same build, fresh env) and verify
const prodUrl = execSync('vercel ls --prod 2>/dev/null | grep -m1 -oE "https://[a-z0-9.-]+\\.vercel\\.app"', { cwd, encoding: 'utf8' }).trim();
console.log('redeploying', prodUrl);
execSync(`vercel redeploy ${prodUrl}`, { cwd, stdio: 'inherit' });

for (let i = 0; i < 12; i++) {
  await new Promise((r) => setTimeout(r, 10000));
  try {
    const res = await fetch('https://beforeaistealsmyjob.space/api/wall', { cache: 'no-store' });
    const j = await res.json();
    if (j.configured !== false && j.total) {
      console.log(`LIVE ✓  total=${j.total}  aiTotal=${j.aiTotal}  widgets=${j.widgets ? 'present' : 'missing'}`);
      process.exit(0);
    }
    console.log(`waiting… attempt ${i + 1}: configured=${j.configured} (CDN cache may need up to 5 min)`);
  } catch (e) { console.log('fetch err:', e.message); }
}
console.log('deploy done; live check still on cached fallback — the /api/wall CDN cache (s-maxage=300) can lag up to 5 minutes.');
