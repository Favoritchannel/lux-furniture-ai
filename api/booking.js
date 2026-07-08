// POST /api/booking  — create a booking
// GET  /api/booking?date=YYYY-MM-DD  — list slots for a date
// Both gated by LUX_PHASE_1_ENABLED.

import { requirePhase } from './_flags.js';
import { supa } from './_supa.js';
import { listAvailable, book, getSlotById } from './_slots.js';
import { sendScheduleEvent } from './_capi.js';

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.length) return xff.split(',')[0].trim();
  return req.headers['x-real-ip'] || req.socket?.remoteAddress || 'unknown';
}

function originAllowed(req) {
  const origin = req.headers.origin || '';
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  if (!origin) return { ok: false };
  const previewSuffix = (process.env.VERCEL_PREVIEW_SUFFIX || '').trim();
  try {
    const u = new URL(origin);
    if (u.host === host) return { ok: true, origin };
    if (previewSuffix && u.host.endsWith(previewSuffix)) return { ok: true, origin };
  } catch { return { ok: false }; }
  const envList = (process.env.ALLOWED_ORIGIN || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (envList.length && envList.includes(origin)) return { ok: true, origin };
  return { ok: false };
}

function setCors(res, origin) {
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    const oc = originAllowed(req);
    if (oc.ok) setCors(res, oc.origin);
    return res.status(204).end();
  }
  if (!requirePhase(1, res)) return;

  const oc = originAllowed(req);
  if (!oc.ok) return res.status(403).json({ error: 'Forbidden' });
  setCors(res, oc.origin);

  if (req.method === 'GET') {
    const date = String(req.query.date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    }
    try {
      const slots = await listAvailable(date);
      return res.status(200).json({ date, slots });
    } catch (e) {
      console.error('[booking GET]', e);
      return res.status(500).json({ error: 'internal', _debug: e.message });
    }
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const data = typeof req.body === 'object' && req.body ? req.body : {};
  const leadId = String(data.lead_id || '').trim();
  const slotId = String(data.slot_id || '').trim();
  if (!leadId || !slotId) return res.status(400).json({ error: 'lead_id and slot_id required' });

  try {
    // Fetch lead to compute CAPI user data
    const { data: lead, error: leadErr } = await supa()
      .from('leads')
      .select('id, name, phone, email, service, fbp, fbc, ip, user_agent, status')
      .eq('id', leadId)
      .single();
    if (leadErr || !lead) return res.status(404).json({ error: 'lead_not_found' });

    const slot = await getSlotById(slotId);
    if (!slot) return res.status(404).json({ error: 'slot_not_found' });
    if (slot.blocked) return res.status(409).json({ error: 'slot_blocked' });

    const result = await book({ slotId, leadId, source: 'form' });
    if (!result.ok) {
      return res.status(409).json({ error: result.error });
    }

    // Best-effort CAPI Schedule event (do not fail request if it errors)
    sendScheduleEvent({
      bookingId: result.booking.id,
      lead,
      fbp: data.fbp || lead.fbp,
      fbc: data.fbc || lead.fbc,
      ip: clientIp(req),
      ua: req.headers['user-agent'] || '',
    }).catch((e) => console.error('[booking CAPI]', e));

    // Best-effort Telegram notification of new booking
    notifyTelegramBookingCreated({ lead, slot, bookingId: result.booking.id })
      .catch((e) => console.error('[booking telegram]', e));

    return res.status(200).json({
      ok: true,
      booking_id: result.booking.id,
      slot: { id: slot.id, date: slot.slot_date, time: slot.slot_time.slice(0, 5) },
    });
  } catch (e) {
    console.error('[booking POST]', e);
    return res.status(500).json({ error: 'internal' });
  }
}

async function notifyTelegramBookingCreated({ lead, slot, bookingId }) {
  const token = process.env.TELEGRAM_BOT_TOKEN || process.env.Telegram_API_KEY;
  const chat = process.env.TELEGRAM_ADMIN_CHAT_ID || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const text = [
    `<b>📅 New booking confirmed</b>`,
    ``,
    `<b>Date:</b> ${slot.slot_date}`,
    `<b>Time:</b> ${slot.slot_time.slice(0, 5)} ET`,
    `<b>Lead:</b> ${esc(lead.name)} (${esc(lead.phone)})`,
    lead.service ? `<b>Service:</b> ${esc(lead.service)}` : '',
    ``,
    `<i>booking_id: <code>${bookingId}</code></i>`,
    `<i>lead_id: <code>${lead.id}</code></i>`,
  ].filter(Boolean).join('\n');
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }),
  });
}
