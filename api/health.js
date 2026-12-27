// GET /api/health — loud, uncached truth about the database connection.
// 200 only when a real query succeeds; 503 otherwise. Exists because
// /api/wall masks every DB failure by design (the page must never break),
// which made the Sep–Dec 2026 expired-token outage invisible for months.
// Point an uptime monitor here, not at the homepage.

import { db } from '../lib/db.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'method-not-allowed' });
  res.setHeader('Cache-Control', 'no-store');

  const client = db();
  if (!client) return res.status(503).json({ ok: false, reason: 'not-configured' });

  try {
    const r = await client.execute('SELECT COUNT(*) AS n FROM notes');
    return res.status(200).json({ ok: true, notes: Number(r.rows[0].n) });
  } catch {
    return res.status(503).json({ ok: false, reason: 'db-unreachable' });
  }
}
