// POST /api/admin
// Body: { action, password, ...args }
//   action = 'list' | 'create' | 'revoke' | 'unrevoke' | 'delete' | 'reset-stats'
// Auth: every request includes admin password. Compared constant-time to env ADMIN_PASSWORD.

import { kvConfigured, hget, hset, hdel, hgetall, hashToObject, parseValue, get, set } from './_kv.js';
import crypto from 'node:crypto';

const ADMIN = process.env.ADMIN_PASSWORD;

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I/O/0/1/L
function genCode(len = 8) {
  const buf = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += ALPHABET[buf[i] % ALPHABET.length];
  return out.slice(0, 4) + '-' + out.slice(4, 8);
}

function safeEqual(a, b) {
  const A = Buffer.from(String(a || ''));
  const B = Buffer.from(String(b || ''));
  if (A.length !== B.length) return false;
  return crypto.timingSafeEqual(A, B);
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': 'https://luxfurniturecleaning.com',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export default async function handler(req, res) {
  Object.entries(CORS_HEADERS).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false });

  if (!ADMIN) return res.status(503).json({ ok: false, error: 'ADMIN_PASSWORD env var not set' });
  if (!kvConfigured()) return res.status(503).json({ ok: false, error: 'KV not configured' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const { action, password } = body || {};

  if (!safeEqual(password, ADMIN)) {
    // small delay to slow brute force
    await new Promise(r => setTimeout(r, 400));
    return res.status(401).json({ ok: false });
  }

  try {
    if (action === 'login') {
      return res.status(200).json({ ok: true });
    }

    if (action === 'list') {
      const raw = await hgetall('guide:codes');
      const obj = hashToObject(raw);
      const codes = Object.entries(obj).map(([code, data]) => ({
        code, ...(typeof data === 'object' ? data : {}),
      })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      const total = parseInt(await get('guide:totalAccesses') || '0', 10) || 0;
      const stats = {
        totalCodes: codes.length,
        activeCodes: codes.filter(c => !c.revoked).length,
        totalAccesses: total,
        uniqueUsers: codes.filter(c => (c.accessCount || 0) > 0).length,
      };
      return res.status(200).json({ ok: true, codes, stats });
    }

    if (action === 'create') {
      const label = String(body.label || '').trim().slice(0, 100) || 'Без имени';
      let code = genCode();
      // Avoid collisions
      let tries = 0;
      while (tries < 5) {
        const exists = await hget('guide:codes', code);
        if (!exists) break;
        code = genCode();
        tries++;
      }
      const data = { label, createdAt: Date.now(), accessCount: 0, lastAccess: null, revoked: false };
      await hset('guide:codes', code, JSON.stringify(data));
      return res.status(200).json({ ok: true, code, ...data });
    }

    if (action === 'revoke' || action === 'unrevoke') {
      const code = String(body.code || '').trim().toUpperCase();
      if (!code) return res.status(400).json({ ok: false });
      const raw = await hget('guide:codes', code);
      const data = parseValue(raw);
      if (!data) return res.status(404).json({ ok: false });
      data.revoked = action === 'revoke';
      await hset('guide:codes', code, JSON.stringify(data));
      return res.status(200).json({ ok: true });
    }

    if (action === 'delete') {
      const code = String(body.code || '').trim().toUpperCase();
      if (!code) return res.status(400).json({ ok: false });
      await hdel('guide:codes', code);
      return res.status(200).json({ ok: true });
    }

    if (action === 'reset-stats') {
      await set('guide:totalAccesses', '0');
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ ok: false, error: 'Unknown action' });
  } catch (e) {
    return res.status(500).json({ ok: false, error: String(e?.message || e) });
  }
}
