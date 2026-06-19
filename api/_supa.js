// Supabase service-role client singleton.
// Never expose this key to the browser. All DB access from server only.
// `ws` is provided as transport because Vercel functions run Node 20.x,
// which lacks native WebSocket required by @supabase/realtime-js.
import { createClient } from '@supabase/supabase-js';
import WebSocket from 'ws';

let _client = null;

export function supa() {
  if (_client) return _client;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
  }
  _client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: WebSocket },
    global: { headers: { 'X-Client-Info': 'lux-vercel/1.0' } },
  });
  return _client;
}
