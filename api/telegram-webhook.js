// POST /api/telegram-webhook — grammy on Vercel webhook mode.
// Validates X-Telegram-Bot-Api-Secret-Token against TELEGRAM_WEBHOOK_SECRET.
// Admin commands: /today /tomorrow /leads /book /cancel /block /unblock /pricing /help

import { Bot, webhookCallback } from 'grammy';
import { requirePhase } from './_flags.js';
import { supa } from './_supa.js';
import {
  listAvailable, book, cancel, blockDate, unblockDate, nextFreeSlots,
} from './_slots.js';
import { etDateString } from './_hours.js';

const ADMIN_CHAT_ID = String(process.env.TELEGRAM_ADMIN_CHAT_ID || process.env.TELEGRAM_CHAT_ID || '').trim();
const BOT_TOKEN = String(process.env.TELEGRAM_BOT_TOKEN || process.env.Telegram_API_KEY || '').trim();
const WEBHOOK_SECRET = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();

let _bot = null;
function getBot() {
  if (_bot) return _bot;
  if (!BOT_TOKEN) throw new Error('TELEGRAM_BOT_TOKEN not set');
  const bot = new Bot(BOT_TOKEN);

  // Guard: only respond to admin chat
  bot.use(async (ctx, next) => {
    const chatId = String(ctx.chat?.id || '');
    if (!ADMIN_CHAT_ID || chatId !== ADMIN_CHAT_ID) {
      console.warn('[tg-bot] unauthorized chat', chatId);
      return;
    }
    await next();
  });

  bot.command('help', async (ctx) => {
    await ctx.reply(
      'Commands:\n' +
      '/today — booked slots today\n' +
      '/tomorrow — booked slots tomorrow\n' +
      '/leads [N] — last N leads (default 10)\n' +
      '/book <lead_id> <slot_id>\n' +
      '/cancel <booking_id>\n' +
      '/block YYYY-MM-DD\n' +
      '/unblock YYYY-MM-DD\n' +
      '/pricing — active price rules\n' +
      '/free [days] — next free slots'
    );
  });

  bot.command('today', async (ctx) => ctx.reply(await dayView(etDateString())));
  bot.command('tomorrow', async (ctx) => {
    const t = new Date();
    t.setUTCDate(t.getUTCDate() + 1);
    await ctx.reply(await dayView(etDateString(t)));
  });

  bot.command('leads', async (ctx) => {
    const arg = parseInt(ctx.match || '10', 10);
    const n = Math.min(Math.max(arg || 10, 1), 30);
    const { data: leads, error } = await supa()
      .from('leads')
      .select('id, created_at, name, phone, service, status, source')
      .order('created_at', { ascending: false })
      .limit(n);
    if (error) return ctx.reply(`error: ${error.message}`);
    if (!leads?.length) return ctx.reply('no leads');
    const lines = leads.map((l) => {
      const when = new Date(l.created_at).toISOString().slice(0, 16).replace('T', ' ');
      const idShort = l.id.slice(0, 8);
      return `${idShort} · ${when} · ${l.name} (${l.phone}) · ${l.status} · ${l.service || '—'}`;
    });
    await ctx.reply(lines.join('\n'));
  });

  bot.command('book', async (ctx) => {
    const parts = String(ctx.match || '').trim().split(/\s+/);
    if (parts.length < 2) return ctx.reply('usage: /book <lead_id> <slot_id>');
    const [leadId, slotId] = parts;
    const r = await book({ slotId, leadId, source: 'telegram' });
    if (!r.ok) return ctx.reply(`failed: ${r.error}`);
    await ctx.reply(`booked: ${r.booking.id}`);
  });

  bot.command('cancel', async (ctx) => {
    const id = String(ctx.match || '').trim();
    if (!id) return ctx.reply('usage: /cancel <booking_id>');
    const r = await cancel(id);
    if (!r.ok) return ctx.reply(`failed: ${r.error}`);
    await ctx.reply(`cancelled: ${r.booking.id}`);
  });

  bot.command('block', async (ctx) => {
    const d = String(ctx.match || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return ctx.reply('usage: /block YYYY-MM-DD');
    await blockDate(d);
    await ctx.reply(`blocked ${d}`);
  });

  bot.command('unblock', async (ctx) => {
    const d = String(ctx.match || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return ctx.reply('usage: /unblock YYYY-MM-DD');
    await unblockDate(d);
    await ctx.reply(`unblocked ${d}`);
  });

  bot.command('pricing', async (ctx) => {
    const { data: rules, error } = await supa()
      .from('price_rules')
      .select('id, rule_key, display_name, base_price_cents, status, confidence')
      .order('status', { ascending: true })
      .order('rule_key', { ascending: true })
      .limit(40);
    if (error) return ctx.reply(`error: ${error.message}`);
    if (!rules?.length) return ctx.reply('no price rules yet — run scripts/derive-pricing-rules.mjs');
    const lines = rules.map((r) => {
      const price = r.base_price_cents != null ? `$${(r.base_price_cents / 100).toFixed(0)}` : '?';
      const conf = r.confidence != null ? ` (${Math.round(r.confidence * 100)}%)` : '';
      return `${r.status === 'active' ? '✓' : '·'} ${r.rule_key} — ${r.display_name} — ${price}${conf}`;
    });
    await ctx.reply(lines.join('\n'));
  });

  bot.command('free', async (ctx) => {
    const days = parseInt(ctx.match || '7', 10) || 7;
    const slots = await nextFreeSlots(Math.min(days * 3, 20));
    if (!slots.length) return ctx.reply('no free slots');
    const lines = slots.map((s) => `${s.slot_date} ${s.slot_time} · ${s.id}`);
    await ctx.reply(lines.join('\n'));
  });

  bot.catch((err) => {
    console.error('[tg-bot]', err);
  });

  _bot = bot;
  return bot;
}

async function dayView(dateStr) {
  const slots = await listAvailable(dateStr);
  if (!slots.length) return `${dateStr}: no slots`;
  // Fetch bookings for these slots
  const ids = slots.map((s) => s.id);
  const { data: bookings } = await supa()
    .from('bookings')
    .select('slot_id, lead_id, status, source')
    .in('slot_id', ids)
    .eq('status', 'confirmed');
  const bySlot = new Map((bookings || []).map((b) => [b.slot_id, b]));
  const leadIds = (bookings || []).map((b) => b.lead_id);
  let leadsMap = new Map();
  if (leadIds.length) {
    const { data: leads } = await supa()
      .from('leads').select('id, name, phone, service').in('id', leadIds);
    leadsMap = new Map((leads || []).map((l) => [l.id, l]));
  }
  const lines = [`📅 ${dateStr}`];
  for (const s of slots) {
    const b = bySlot.get(s.id);
    if (b) {
      const lead = leadsMap.get(b.lead_id);
      const label = lead ? `${lead.name} (${lead.phone})` : b.lead_id.slice(0, 8);
      lines.push(`${s.slot_time} 🔒 ${label}`);
    } else if (s.blocked) {
      lines.push(`${s.slot_time} ⛔ blocked`);
    } else {
      lines.push(`${s.slot_time} ⚪ free`);
    }
  }
  return lines.join('\n');
}

export const config = { api: { bodyParser: true } };

export default async function handler(req, res) {
  if (!requirePhase(1, res)) return;

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method not allowed' });
  }

  // Validate Telegram secret token
  const got = req.headers['x-telegram-bot-api-secret-token'];
  if (!WEBHOOK_SECRET || got !== WEBHOOK_SECRET) {
    return res.status(401).json({ error: 'invalid secret' });
  }

  try {
    const bot = getBot();
    const callback = webhookCallback(bot, 'http');
    await callback(req, res);
  } catch (e) {
    console.error('[tg-webhook]', e);
    if (!res.writableEnded) res.status(500).json({ error: 'internal' });
  }
}
