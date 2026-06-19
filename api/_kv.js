// Lightweight Upstash REST helper. Works with Vercel KV (Marketplace) or direct Upstash.
// Required env vars: KV_REST_API_URL, KV_REST_API_TOKEN
// (Both auto-populated by Vercel if you link a Marketplace KV/Upstash database.)

const URL = process.env.KV_REST_API_URL;
const TOKEN = process.env.KV_REST_API_TOKEN;

export const kvConfigured = () => Boolean(URL && TOKEN);

async function call(parts, body) {
  if (!kvConfigured()) throw new Error('KV_NOT_CONFIGURED');
  const path = parts.map(encodeURIComponent).join('/');
  const init = {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
  };
  if (body) init.body = JSON.stringify(body);
  const r = await fetch(`${URL}/${path}`, init);
  const j = await r.json();
  if (j.error) throw new Error(`KV_ERROR: ${j.error}`);
  return j.result;
}

export const hget    = (key, field)         => call(['hget', key, field]);
export const hset    = (key, field, value)  => call(['hset', key, field, typeof value === 'string' ? value : JSON.stringify(value)]);
export const hdel    = (key, field)         => call(['hdel', key, field]);
export const hgetall = (key)                => call(['hgetall', key]);
export const incr    = (key)                => call(['incr', key]);
export const get     = (key)                => call(['get', key]);
export const set     = (key, value)         => call(['set', key, typeof value === 'string' ? value : JSON.stringify(value)]);

// Parse value that came back from KV — Upstash returns JSON-encoded values for some commands.
export const parseValue = (v) => {
  if (v === null || v === undefined) return null;
  if (typeof v === 'object') return v;
  try { return JSON.parse(v); } catch { return v; }
};

// Convert hgetall flat array [key1, val1, key2, val2, ...] (Upstash format) into object.
export const hashToObject = (raw) => {
  if (!raw) return {};
  if (!Array.isArray(raw)) return raw; // already object
  const out = {};
  for (let i = 0; i < raw.length; i += 2) out[raw[i]] = parseValue(raw[i + 1]);
  return out;
};
