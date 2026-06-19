// POST /api/guide-auth { code }
// Validates a personal code against KV. On success, increments access count and returns ok.
// On revoked/missing code, returns 401.

import { kvConfigured, hget, hset, parseValue, incr } from './_kv.js';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': 'https://luxfurniturecleaning.com',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export default async function handler(req, res) {
  Object.entries(CORS_HEADERS).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false });

  if (!kvConfigured()) {
    return res.status(503).json({ ok: false, error: 'KV not configured. Admin: link Vercel KV in Storage tab and set ADMIN_PASSWORD env var.' });
  }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const code = String(body?.code || '').trim().toUpperCase();
  if (!code || code.length < 4 || code.length > 32) return res.status(400).json({ ok: false });

  let raw;
  try { raw = await hget('guide:codes', code); } catch (e) {
    return res.status(500).json({ ok: false, error: 'KV error' });
  }
  const data = parseValue(raw);
  if (!data || data.revoked) return res.status(401).json({ ok: false });

  // increment usage
  const now = Date.now();
  const updated = { ...data, accessCount: (data.accessCount || 0) + 1, lastAccess: now };
  try {
    await hset('guide:codes', code, JSON.stringify(updated));
    await incr('guide:totalAccesses');
  } catch {}

  return res.status(200).json({ ok: true, label: data.label || null });
}
