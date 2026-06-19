// POST /api/retell-webhook
// Retell sends call_started / call_ended / call_analyzed events here.
// On call_ended: download recording MP3, push to Telegram team chat.
// Signed via X-Retell-Signature (HMAC-SHA256 of raw body with RETELL_WEBHOOK_SECRET).

import { createHmac } from 'node:crypto';
import { supa } from './_supa.js';

export const config = { api: { bodyParser: false } };

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function verifySignature(rawBody, header, secret) {
  if (!secret) return true; // not configured → allow (dev only)
  if (!header) return false;
  const computed = createHmac('sha256', secret).update(rawBody).digest('hex');
  return header === computed || header === `sha256=${computed}`;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method not allowed' });
  }
  const raw = await readRaw(req);
  const secret = process.env.RETELL_WEBHOOK_SECRET;
  const sig = req.headers['x-retell-signature'] || req.headers['x-retell-signature-256'] || '';
  if (!verifySignature(raw, sig, secret)) {
    return res.status(401).json({ error: 'invalid signature' });
  }

  let payload;
  try { payload = JSON.parse(raw.toString('utf8')); }
  catch { return res.status(400).json({ error: 'invalid json' }); }

  const event = payload.event || payload.type || '';
  const call = payload.call || payload.data || payload;
  const callId = call.call_id || call.callId;

  try {
    if (event === 'call_started') {
      await supa()
        .from('call_events')
        .upsert(
          { retell_call_id: callId, status: 'ongoing' },
          { onConflict: 'retell_call_id' }
        );
    } else if (event === 'call_ended' || event === 'call_analyzed') {
      const duration = call.call_cost?.total_duration_seconds || call.duration_ms ? Math.round((call.duration_ms || 0) / 1000) : null;
      const transcript = call.transcript || call.transcript_object || null;
      const transcriptText = typeof transcript === 'string'
        ? transcript
        : Array.isArray(transcript)
          ? transcript.map((t) => `[${t.role}] ${t.content}`).join('\n')
          : null;
      const recordingUrl = call.recording_url || call.recordingUrl || null;
      const summary = call.call_analysis?.call_summary || call.analysis?.summary || null;

      const updates = {
        status: event === 'call_ended' ? 'ended' : undefined,
        duration_sec: duration,
        transcript: transcriptText,
        summary,
        recording_url: recordingUrl,
        call_analysis: call.call_analysis || call.analysis || null,
        ended_at: new Date().toISOString(),
      };
      Object.keys(updates).forEach((k) => updates[k] === undefined && delete updates[k]);

      await supa()
        .from('call_events')
        .upsert(
          { retell_call_id: callId, ...updates },
          { onConflict: 'retell_call_id' }
        );

      if (event === 'call_ended' && recordingUrl) {
        sendRecordingToTelegram({
          callId,
          recordingUrl,
          summary,
          duration,
          transcriptText,
          dynamicVars: call.retell_llm_dynamic_variables || {},
        }).catch((e) => console.error('[retell tg]', e));
      }
    }

    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('[retell-webhook]', e?.message || e);
    return res.status(200).json({ ok: false }); // never 5xx → Retell retries spam
  }
}

async function sendRecordingToTelegram({ callId, recordingUrl, summary, duration, transcriptText, dynamicVars }) {
  const token = process.env.TELEGRAM_BOT_TOKEN || process.env.Telegram_API_KEY;
  const chat = process.env.TELEGRAM_ADMIN_CHAT_ID || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) return;

  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = [
    `<b>🎙 Anna call recorded</b>`,
    ``,
    dynamicVars?.name ? `<b>Lead:</b> ${esc(dynamicVars.name)}` : null,
    dynamicVars?.service ? `<b>Service:</b> ${esc(dynamicVars.service)}` : null,
    duration ? `<b>Duration:</b> ${duration}s` : null,
    summary ? `\n<b>Summary:</b>\n${esc(summary).slice(0, 1500)}` : null,
    `\n<i>call_id: <code>${esc(callId)}</code></i>`,
  ].filter(Boolean);
  const caption = lines.join('\n');

  try {
    // Fetch recording bytes (Retell URL is public for ~7d).
    const audioResp = await fetch(recordingUrl);
    if (!audioResp.ok) throw new Error(`recording fetch ${audioResp.status}`);
    const audioBuf = Buffer.from(await audioResp.arrayBuffer());

    const form = new FormData();
    form.append('chat_id', String(chat));
    form.append('parse_mode', 'HTML');
    form.append('caption', caption.length > 1024 ? caption.slice(0, 1020) + '…' : caption);
    const mime = recordingUrl.endsWith('.wav') ? 'audio/wav' : 'audio/mpeg';
    const ext = recordingUrl.endsWith('.wav') ? 'wav' : 'mp3';
    form.append('audio', new Blob([audioBuf], { type: mime }), `call-${callId}.${ext}`);
    form.append('title', `Anna call — ${dynamicVars?.name || 'lead'}`);

    const r = await fetch(`https://api.telegram.org/bot${token}/sendAudio`, { method: 'POST', body: form });
    if (!r.ok) {
      // fallback to text message with URL
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chat,
          parse_mode: 'HTML',
          text: caption + `\n\n<a href="${esc(recordingUrl)}">Recording link</a>`,
          disable_web_page_preview: true,
        }),
      });
    }
  } catch (e) {
    console.error('[retell-webhook tg audio]', e?.message || e);
    // best-effort fallback
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chat,
        parse_mode: 'HTML',
        text: caption + `\n\nRecording: ${esc(recordingUrl)}`,
        disable_web_page_preview: true,
      }),
    }).catch(() => {});
  }
}
