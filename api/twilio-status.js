// POST /api/twilio-status — Twilio Message Status webhook (form-encoded).
// Updates sms_messages.status by MessageSid.

import { supa } from './_supa.js';

export const config = { api: { bodyParser: true } };

function parseForm(body) {
  if (typeof body === 'string') {
    const out = {};
    for (const [k, v] of new URLSearchParams(body)) out[k] = v;
    return out;
  }
  return body || {};
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).end();
  }
  const form = parseForm(req.body);
  const sid = form.MessageSid || form.SmsSid;
  const status = form.MessageStatus || form.SmsStatus;
  const errorCode = form.ErrorCode || null;
  if (!sid) return res.status(200).end();
  try {
    await supa()
      .from('sms_messages')
      .update({ status, error_code: errorCode })
      .eq('twilio_sid', sid);
  } catch (e) {
    console.error('[twilio-status]', e?.message || e);
  }
  return res.status(200).end();
}
