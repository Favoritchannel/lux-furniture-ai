// POST /api/retell-tool/sms-handoff  body: {args: {lead_id, summary, tentative_slot_id?, photos_requested?}}
// Sends client SMS via Twilio + Telegram alert to team + books tentative slot if given.

import { requirePhase } from '../_flags.js';
import { supa } from '../_supa.js';
import { book, getSlotById } from '../_slots.js';

async function sendTwilioSms({ to, body }) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  if (!sid || !token || !from) return { sent: false, reason: 'twilio_not_configured' };

  const url = `https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`;
  const auth = Buffer.from(`${sid}:${token}`).toString('base64');
  const params = new URLSearchParams({ From: from, To: to, Body: body });
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) return { sent: false, reason: json?.message || `twilio ${r.status}`, raw: json };
  return { sent: true, sid: json.sid, status: json.status };
}

async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN || process.env.Telegram_API_KEY;
  const chat = process.env.TELEGRAM_ADMIN_CHAT_ID || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, parse_mode: 'HTML', text, disable_web_page_preview: true }),
  }).catch(() => {});
}

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export default async function handler(req, res) {
  if (!requirePhase(2, res)) return;
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method not allowed' });
  }
  const data = typeof req.body === 'object' && req.body ? req.body : {};
  const args = data.args || data.parameters || data;
  const leadId = String(args.lead_id || '').trim();
  if (!leadId) return res.status(200).json({ ok: false, error: 'lead_id required' });

  try {
    const { data: lead, error } = await supa()
      .from('leads')
      .select('id, name, phone, service, photos')
      .eq('id', leadId)
      .single();
    if (error || !lead) return res.status(200).json({ ok: false, error: 'lead_not_found' });

    const firstName = String(lead.name || 'there').split(/\s+/)[0];
    const photosRequested = args.photos_requested !== false;
    const smsBody =
      `Hi ${firstName} — this is the LUX Furniture Cleaning team. ` +
      `Anna passed along your request. We'll reach out in about 10 minutes to confirm everything. ` +
      (photosRequested ? `If you can text a couple of photos of the ${lead.service || 'piece'}, we'll lock in an exact quote. ` : '') +
      `Thanks!`;

    const smsResult = await sendTwilioSms({ to: lead.phone, body: smsBody });

    // Insert sms_messages row
    await supa()
      .from('sms_messages')
      .insert({
        lead_id: leadId,
        direction: 'outbound',
        from_e164: process.env.TWILIO_FROM_NUMBER || null,
        to_e164: lead.phone,
        body: smsBody,
        twilio_sid: smsResult.sid || null,
        kind: 'handoff',
        status: smsResult.sent ? (smsResult.status || 'queued') : 'failed',
        error_code: smsResult.sent ? null : (smsResult.reason || null),
      });

    // Update lead status + last_contact
    await supa()
      .from('leads')
      .update({ status: 'handoff', last_contact_at: new Date().toISOString() })
      .eq('id', leadId);

    // Tentative slot booking (if Anna picked one)
    let bookingResult = null;
    const slotId = args.tentative_slot_id;
    if (slotId) {
      const slot = await getSlotById(slotId);
      if (slot && !slot.blocked) {
        const r = await book({ slotId, leadId, source: 'retell', notes: 'tentative — pending team confirmation' });
        bookingResult = r;
      }
    }

    // Telegram alert
    await sendTelegram(
      `<b>🔔 Anna handoff</b>\n` +
      `\n<b>Lead:</b> ${esc(lead.name)} (${esc(lead.phone)})` +
      (lead.service ? `\n<b>Service:</b> ${esc(lead.service)}` : '') +
      (args.summary ? `\n\n<b>Summary:</b>\n${esc(args.summary)}` : '') +
      (bookingResult?.ok
        ? `\n\n<b>Tentative slot:</b> booked (id ${bookingResult.booking.id.slice(0, 8)})`
        : (slotId ? `\n\n<b>Tentative slot:</b> failed (${bookingResult?.error || 'unknown'})` : '')) +
      `\n\n<b>SMS:</b> ${smsResult.sent ? '✓ sent' : `✗ ${esc(smsResult.reason)}`}` +
      `\n\n<i>lead_id: <code>${esc(leadId)}</code></i>`
    );

    return res.status(200).json({
      ok: true,
      sms_sent: smsResult.sent,
      booking: bookingResult,
    });
  } catch (e) {
    console.error('[sms-handoff]', e?.message || e);
    return res.status(200).json({ ok: false, error: String(e?.message || e) });
  }
}
