// POST /api/lead — accepts form submissions, forwards to Telegram (+ Formspree optional).
// Env vars required on Vercel:
//   TELEGRAM_BOT_TOKEN  — bot token from @BotFather
//   TELEGRAM_CHAT_ID    — chat id (e.g. 123456789)
// Optional:
//   Telegram_API_KEY    - legacy alias for TELEGRAM_BOT_TOKEN
//   META_PIXEL_ID       - Meta Pixel id
//   META_CAPI_TOKEN     - Meta Conversions API access token
//   META_GRAPH_VERSION  - optional, defaults to v23.0
//   META_TEST_EVENT_CODE - optional code from Meta Events Manager > Test Events
//   FORMSPREE_ENDPOINT  — full URL, e.g. https://formspree.io/f/mjgjeoae
//   ALLOWED_ORIGIN      — comma-separated list of allowed Origins; if unset,
//                         only same-origin requests (Origin host == request host) are allowed.
//   LUX_PHASE_1_ENABLED — when 'true', also INSERT lead row into Supabase and
//                         return lead_id so the client can render the booking widget.

import { phaseEnabled } from './_flags.js';
import { supa } from './_supa.js';

// ── Security limits ──────────────────────────────────────────────
const LIMITS = {
  name: 100,
  phone: 40,
  email: 254,
  city: 80,
  service: 80,
  message: 2000,
  promo: 60,
  interested: 80,
  source: 40,
};
const MAX_BODY_BYTES = 4 * 1024 * 1024;     // 4 MB (allow up to 5 resized photos as base64)
const MAX_PHOTOS = 5;
const MAX_PHOTO_BYTES = 800 * 1024;         // 800 KB per photo (after client resize)
const RATE_WINDOW_MS = 10 * 60 * 1000;      // 10 min
const RATE_MAX = 5;                         // 5 submissions / window / IP
const MIN_TIME_ON_PAGE_MS = 2000;           // reject submits < 2s after page load

// ── In-memory rate limiter (best-effort on warm function instances) ──
// Note: Vercel Node functions share memory per-instance only. This catches
// trivial floods; for production-grade throttling use Vercel KV / Upstash.
const rateBuckets = new Map();
function rateLimit(ip) {
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    rateBuckets.set(ip, { start: now, count: 1 });
    // Opportunistic cleanup
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets) {
        if (now - v.start > RATE_WINDOW_MS) rateBuckets.delete(k);
      }
    }
    return { allowed: true };
  }
  bucket.count += 1;
  if (bucket.count > RATE_MAX) return { allowed: false, retryAfter: Math.ceil((RATE_WINDOW_MS - (now - bucket.start)) / 1000) };
  return { allowed: true };
}

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length) return xff.split(',')[0].trim();
  return req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
}

const esc = (s) =>
  String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

function cap(str, max) {
  const s = String(str == null ? '' : str);
  return s.length > max ? s.slice(0, max) : s;
}

function normalizeUsPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return `1${digits}`;
  return digits;
}

function cleanGraphVersion(version) {
  const v = String(version || 'v23.0').trim();
  return /^v\d+\.\d+$/.test(v) ? v : 'v23.0';
}

function env(...names) {
  for (const name of names) {
    const value = process.env[name];
    if (value && String(value).trim()) return String(value).trim();
  }
  return '';
}

function originAllowed(req) {
  const origin = req.headers.origin || '';
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  if (!origin) return { ok: false, reason: 'missing origin' };

  // Always allow same-origin OR any Vercel preview of this project.
  // VERCEL_PREVIEW_SUFFIX is the project-specific preview host suffix,
  // e.g. "-your-team.vercel.app". Left unset in public code.
  const previewSuffix = (process.env.VERCEL_PREVIEW_SUFFIX || '').trim();
  try {
    const u = new URL(origin);
    if (u.host === host) return { ok: true, origin };
    if (previewSuffix && u.host.endsWith(previewSuffix)) return { ok: true, origin };
  } catch { return { ok: false, reason: 'malformed origin' }; }

  // Production ALLOWED_ORIGIN allowlist (comma-separated).
  const envList = (process.env.ALLOWED_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (envList.length && envList.includes(origin)) return { ok: true, origin };
  return { ok: false, reason: 'cross-origin' };
}

function corsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

// ── Telegram photo senders (multipart via native FormData) ────────
async function sendTelegramPhoto(token, chat, buf, caption) {
  try {
    const form = new FormData();
    form.append('chat_id', String(chat));
    form.append('parse_mode', 'HTML');
    // Telegram caption limit is 1024 chars
    form.append('caption', caption.length > 1024 ? caption.slice(0, 1020) + '…' : caption);
    form.append('photo', new Blob([buf], { type: 'image/jpeg' }), 'photo.jpg');
    const r = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, { method: 'POST', body: form });
    return { channel: 'telegram-photo', ok: r.ok, status: r.status };
  } catch (e) {
    return { channel: 'telegram-photo', ok: false, error: String(e) };
  }
}

async function sendTelegramMediaGroup(token, chat, buffers, caption) {
  try {
    const form = new FormData();
    form.append('chat_id', String(chat));
    const cap1024 = caption.length > 1024 ? caption.slice(0, 1020) + '…' : caption;
    const media = buffers.map((_, i) => ({
      type: 'photo',
      media: `attach://photo${i}`,
      ...(i === 0 ? { caption: cap1024, parse_mode: 'HTML' } : {}),
    }));
    form.append('media', JSON.stringify(media));
    buffers.forEach((buf, i) => {
      form.append(`photo${i}`, new Blob([buf], { type: 'image/jpeg' }), `photo${i}.jpg`);
    });
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMediaGroup`, { method: 'POST', body: form });
    return { channel: 'telegram-mediagroup', ok: r.ok, status: r.status };
  } catch (e) {
    return { channel: 'telegram-mediagroup', ok: false, error: String(e) };
  }
}

export default async function handler(req, res) {
  // ── Preflight / method gate ──
  if (req.method === 'OPTIONS') {
    const originCheck = originAllowed(req);
    if (originCheck.ok) {
      Object.entries(corsHeaders(originCheck.origin)).forEach(([k, v]) => res.setHeader(k, v));
    }
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // ── Origin check ──
  const originCheck = originAllowed(req);
  if (!originCheck.ok) return res.status(403).json({ error: 'Forbidden' });
  Object.entries(corsHeaders(originCheck.origin)).forEach(([k, v]) => res.setHeader(k, v));

  // ── Rate limit ──
  const ip = clientIp(req);
  const rl = rateLimit(ip);
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfter));
    return res.status(429).json({ error: 'Too many requests' });
  }

  // ── Body size / shape ──
  const contentLength = parseInt(req.headers['content-length'] || '0', 10);
  if (contentLength > MAX_BODY_BYTES) return res.status(413).json({ error: 'Payload too large' });

  const data = typeof req.body === 'object' && req.body ? req.body : {};

  // ── Honeypot (invisible field) ──
  if (data._gotcha) return res.status(200).json({ ok: true });

  // ── Timing check (sub-2s submissions are bots) ──
  const submittedAt = parseInt(data._t || 0, 10);
  if (submittedAt && Date.now() - submittedAt < MIN_TIME_ON_PAGE_MS) {
    return res.status(200).json({ ok: true }); // silent drop
  }

  // ── Normalize + cap ──
  const name = cap(String(data.name || '').trim(), LIMITS.name);
  const phone = cap(String(data.phone || '').trim(), LIMITS.phone);
  if (!name || !phone) return res.status(400).json({ error: 'name and phone are required' });

  // Basic phone sanity: must contain at least 7 digits
  const digitCount = (phone.match(/\d/g) || []).length;
  if (digitCount < 7 || digitCount > 20) return res.status(400).json({ error: 'invalid phone' });

  const email = cap(String(data.email || '').trim(), LIMITS.email);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'invalid email' });
  }

  const city = cap(String(data.city || '').trim(), LIMITS.city);
  const service = cap(String(data.service || '').trim(), LIMITS.service);
  const message = cap(String(data.message || '').trim(), LIMITS.message);
  const promo = cap(String(data.promo_code || '').trim(), LIMITS.promo);
  const interested = cap(String(data.interested_in_care || '').trim(), LIMITS.interested);
  const source = cap(String(data.source || 'contact-form').trim(), LIMITS.source);

  // ── Build Telegram payload ──
  const isPopup = source === 'lead-popup';
  const title = isPopup
    ? '⚡ Popup lead — LUX Furniture Cleaning'
    : '🧽 New Quote Request — LUX Furniture Cleaning';

  const lines = [`<b>${title}</b>`, ''];
  lines.push(`<b>👤 Name:</b> ${esc(name)}`);
  lines.push(`<b>📞 Phone:</b> ${esc(phone)}`);
  if (city) lines.push(`<b>📍 City/ZIP:</b> ${esc(city)}`);
  if (email) lines.push(`<b>✉️ Email:</b> ${esc(email)}`);
  if (service) lines.push(`<b>🛋 Service:</b> ${esc(service)}`);
  if (message) lines.push(`<b>💬 Details:</b> ${esc(message)}`);
  if (promo) lines.push('', `<b>🎟 Promo:</b> <code>${esc(promo)}</code>`);
  if (interested) lines.push(`<b>🌿 Interest:</b> ${esc(interested)}`);
  lines.push('', `<i>Source: ${esc(source)} · IP: ${esc(ip)}</i>`);
  const text = lines.join('\n');

  const token = env('TELEGRAM_BOT_TOKEN', 'TELEGRAM_API_KEY', 'Telegram_API_KEY');
  const chat = env('TELEGRAM_CHAT_ID', 'Telegram_CHAT_ID');
  const formspree = env('FORMSPREE_ENDPOINT');

  // ── Parse + validate uploaded photos ──
  // Accept Array<string> of data URLs `data:image/...;base64,...`
  let photosRaw = Array.isArray(data.photos) ? data.photos : [];
  photosRaw = photosRaw.slice(0, MAX_PHOTOS);
  const photoBuffers = [];
  for (const url of photosRaw) {
    if (typeof url !== 'string') continue;
    const m = url.match(/^data:image\/(jpeg|jpg|png|webp);base64,(.+)$/i);
    if (!m) continue;
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > MAX_PHOTO_BYTES) continue; // reject oversized
    photoBuffers.push(buf);
  }

  // Event id used both for Meta CAPI Lead dedup and for storing alongside lead row.
  const eventId = String(data._event_id || '').slice(0, 80) ||
    `lead-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  // ── Phase 1: persist lead into Supabase (best-effort, doesn't block delivery) ──
  let leadId = null;
  if (phaseEnabled(1)) {
    try {
      const photosMeta = photoBuffers.map((b, i) => ({ idx: i, size: b.length, mime: 'image/jpeg' }));
      const { data: row, error } = await supa()
        .from('leads')
        .insert({
          name,
          phone,
          email: email || null,
          service: service || null,
          message: message || null,
          source,
          ip,
          user_agent: req.headers['user-agent'] || null,
          photos: photosMeta,
          fbp: String(data._fbp || '').slice(0, 200) || null,
          fbc: String(data._fbc || '').slice(0, 200) || null,
          event_id: eventId,
        })
        .select('id')
        .single();
      if (error) console.error('[lead db insert]', error.message);
      else leadId = row.id;
    } catch (e) {
      console.error('[lead db insert]', e);
    }
  }

  // ── Phase 2: fire-and-forget Retell trigger (Anna calls back within 30s) ──
  if (leadId && phaseEnabled(2)) {
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    if (host) {
      fetch(`https://${host}/api/retell-trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lead_id: leadId }),
      }).catch((e) => console.error('[retell-trigger fire]', e?.message || e));
    }
  }

  const jobs = [];

  // Telegram: send photos first (with caption), then text-only fallback only if no photos
  if (token && chat) {
    if (photoBuffers.length === 1) {
      jobs.push(sendTelegramPhoto(token, chat, photoBuffers[0], text));
    } else if (photoBuffers.length > 1) {
      jobs.push(sendTelegramMediaGroup(token, chat, photoBuffers, text));
    } else {
      jobs.push(
        fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chat,
            parse_mode: 'HTML',
            text,
            disable_web_page_preview: true,
          }),
        }).then((r) => ({ channel: 'telegram', ok: r.ok, status: r.status }))
          .catch((e) => ({ channel: 'telegram', ok: false, error: String(e) }))
      );
    }
  }

  if (formspree) {
    const fsBody = { name, phone, email, city, service, message, promo_code: promo, interested_in_care: interested, source };
    jobs.push(
      fetch(formspree, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(fsBody),
      }).then((r) => ({ channel: 'formspree', ok: r.ok, status: r.status }))
        .catch((e) => ({ channel: 'formspree', ok: false, error: String(e) }))
    );
  }

  // ── Meta Conversions API: server-side Lead event for iOS attribution ──
  const META_PIXEL_ID = env('META_PIXEL_ID', 'FACEBOOK_PIXEL_ID', 'FB_PIXEL_ID');
  const META_CAPI_TOKEN = env('META_CAPI_TOKEN', 'FACEBOOK_CAPI_TOKEN', 'FB_CAPI_TOKEN');
  if (META_PIXEL_ID && META_CAPI_TOKEN) {
    // eventId is generated higher up so it can be persisted with the lead row.
    const sha256 = async (s) => {
      const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s).trim().toLowerCase()));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2,'0')).join('');
    };
    const graphVersion = cleanGraphVersion(env('META_GRAPH_VERSION'));
    const phoneDigits = normalizeUsPhone(phone);
    const ip = clientIp(req);
    const ua = req.headers['user-agent'] || '';
    // best-effort fbp/fbc cookies (passed by client if present)
    const fbp = String(data._fbp || '').slice(0, 200) || undefined;
    const fbclid = String(data._fbclid || '').slice(0, 500);
    const fbc = String(data._fbc || '').slice(0, 200) || (fbclid ? `fb.1.${Date.now()}.${fbclid}` : undefined);
    const [firstName, ...lastNameParts] = name.split(/\s+/).filter(Boolean);
    const lastName = lastNameParts.join(' ');
    const userData = {
      ph:    phoneDigits ? [await sha256(phoneDigits)] : undefined,
      em:    email       ? [await sha256(email)]       : undefined,
      fn:    firstName   ? [await sha256(firstName)]   : undefined,
      ln:    lastName    ? [await sha256(lastName)]    : undefined,
      client_ip_address:  ip && ip !== 'unknown' ? ip : undefined,
      client_user_agent:  ua || undefined,
      fbp, fbc,
    };
    Object.keys(userData).forEach(k => userData[k] === undefined && delete userData[k]);
    const capiBody = {
      data: [{
        event_name: 'Lead',
        event_time: Math.floor(Date.now() / 1000),
        event_id:   eventId,
        event_source_url: `https://luxfurniturecleaning.com/${source === 'lead-popup' ? '#lead-popup' : '#contact'}`,
        action_source: 'website',
        user_data: userData,
        custom_data: { content_name: service || 'Quote Request', content_category: source || 'lead-form' },
      }],
    };
    const testEventCode = env('META_TEST_EVENT_CODE');
    if (testEventCode) capiBody.test_event_code = testEventCode;
    jobs.push(
      fetch(`https://graph.facebook.com/${graphVersion}/${META_PIXEL_ID}/events?access_token=${META_CAPI_TOKEN}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(capiBody),
      })
        .then(async (r) => ({ channel: 'meta-capi', ok: r.ok, status: r.status, body: r.ok ? null : await r.text().catch(() => null) }))
        .catch((e) => ({ channel: 'meta-capi', ok: false, error: String(e) }))
    );
  }

  if (jobs.length === 0) {
    return res.status(500).json({ error: 'No delivery channel configured on server' });
  }

  const results = await Promise.all(jobs);
  // Lead delivery success = any of telegram / formspree succeeded.
  // Meta CAPI failure should NOT fail the request (analytics is best-effort).
  const deliveryOk = results.filter(r => r.channel !== 'meta-capi').some((r) => r.ok);
  return res.status(deliveryOk ? 200 : 502).json({ ok: deliveryOk, lead_id: leadId });
}
