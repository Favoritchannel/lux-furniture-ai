// Meta Conversions API helper.
// Supports Lead, Schedule, Purchase events with SHA-256 hashed user data + dedup via event_id.

const cleanGraphVersion = (v) => {
  const s = String(v || 'v23.0').trim();
  return /^v\d+\.\d+$/.test(s) ? s : 'v23.0';
};

const sha256 = async (s) => {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s).trim().toLowerCase()));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
};

const normalizeUsPhone = (phone) => {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return `1${digits}`;
  return digits;
};

export async function buildUserData({ name, email, phone, ip, ua, fbp, fbc, fbclid }) {
  const [firstName, ...rest] = String(name || '').split(/\s+/).filter(Boolean);
  const lastName = rest.join(' ');
  const phoneDigits = normalizeUsPhone(phone);
  const ud = {
    ph: phoneDigits ? [await sha256(phoneDigits)] : undefined,
    em: email ? [await sha256(email)] : undefined,
    fn: firstName ? [await sha256(firstName)] : undefined,
    ln: lastName ? [await sha256(lastName)] : undefined,
    client_ip_address: ip && ip !== 'unknown' ? ip : undefined,
    client_user_agent: ua || undefined,
    fbp,
    fbc: fbc || (fbclid ? `fb.1.${Date.now()}.${fbclid}` : undefined),
  };
  Object.keys(ud).forEach((k) => ud[k] === undefined && delete ud[k]);
  return ud;
}

// Send a single server-side event. Returns {ok, status, body?}.
export async function sendCapiEvent({
  pixelId, token, graphVersion,
  eventName, eventId, eventSourceUrl, actionSource = 'website',
  userData, customData = {}, testEventCode,
}) {
  if (!pixelId || !token) return { channel: 'meta-capi', ok: false, reason: 'capi not configured' };
  const version = cleanGraphVersion(graphVersion || process.env.META_GRAPH_VERSION);
  const body = {
    data: [{
      event_name: eventName,
      event_time: Math.floor(Date.now() / 1000),
      event_id: eventId,
      event_source_url: eventSourceUrl,
      action_source: actionSource,
      user_data: userData,
      custom_data: customData,
    }],
  };
  if (testEventCode) body.test_event_code = testEventCode;
  try {
    const r = await fetch(`https://graph.facebook.com/${version}/${pixelId}/events?access_token=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { channel: 'meta-capi', ok: r.ok, status: r.status, body: r.ok ? null : await r.text().catch(() => null) };
  } catch (e) {
    return { channel: 'meta-capi', ok: false, error: String(e) };
  }
}

// Convenience: Schedule event for a booking (event_id = "sched-<booking_id>" for dedup).
export async function sendScheduleEvent({ bookingId, lead, fbp, fbc, ip, ua, valueCents }) {
  const pixelId = process.env.META_PIXEL_ID;
  const token = process.env.META_CAPI_TOKEN;
  if (!pixelId || !token) return { channel: 'meta-capi', ok: false, reason: 'capi not configured' };
  const userData = await buildUserData({
    name: lead.name, email: lead.email, phone: lead.phone,
    ip: ip || lead.ip, ua: ua || lead.user_agent,
    fbp: fbp || lead.fbp, fbc: fbc || lead.fbc,
  });
  return sendCapiEvent({
    pixelId, token,
    eventName: 'Schedule',
    eventId: `sched-${bookingId}`,
    eventSourceUrl: 'https://luxfurniturecleaning.com/#contact',
    userData,
    customData: {
      content_name: lead.service || 'Furniture cleaning',
      ...(valueCents ? { value: valueCents / 100, currency: 'USD' } : {}),
    },
    testEventCode: process.env.META_TEST_EVENT_CODE,
  });
}
