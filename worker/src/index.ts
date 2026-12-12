interface Env {
  ALLOWED_ORIGIN: string;
  FROM_EMAIL: string;
  TO_EMAIL: string;
  RESEND_API_KEY: string;
  TURNSTILE_SECRET_KEY?: string;
  ADMIN_SECRET?: string;
  LEADERBOARD_KV?: KVNamespace;
}

interface ContactPayload {
  name?: string;
  email?: string;
  subject?: string;
  message?: string;
  locale?: string;
  website?: string;
  turnstileToken?: string;
}

interface LeaderboardEntry {
  id: string;
  name: string;
  score: number;
  date: string;
}

interface CoffeeStats {
  todayDate: string;
  today: number;
  total: number;
}

interface CoffeeLog {
  at: string;
  ip: string;
  country: string;
  city: string;
  nickname: string;
}

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 8;
const LEADERBOARD_KEY = 'snake:top10';
const COFFEE_STATS_KEY = 'coffee:stats';
const COFFEE_LOGS_KEY = 'coffee:logs';
const ipHits = new Map<string, { count: number; resetAt: number }>();

function getIstanbulDate(): string {
  const now = new Date(Date.now() + 3 * 60 * 60 * 1000);
  return now.toISOString().slice(0, 10);
}

const MESSAGES = {
  tr: {
    invalidInput: 'Lütfen tüm alanları geçerli şekilde doldurun.',
    rateLimited: 'Çok fazla istek gönderdiniz. Lütfen bir dakika sonra tekrar deneyin.',
    turnstileFailed: 'Güvenlik doğrulaması başarısız oldu. Lütfen tekrar deneyin.',
    sendFailed: 'E-posta gönderilirken bir hata oluştu.',
    autoReplySubject: 'Mesajınız ulaştı — Arslan Görkem Şimşek',
    autoReplyBody: (name: string) =>
      `Merhaba ${name},\n\nMesajınız elime ulaştı, en kısa sürede dönüş yapacağım.\n\nSevgiler,\nArslan Görkem Şimşek\nhttps://arslangorkemsimsek.com.tr`,
  },
  en: {
    invalidInput: 'Please fill out all fields with valid information.',
    rateLimited: 'Too many requests. Please try again in a minute.',
    turnstileFailed: 'Security verification failed. Please try again.',
    sendFailed: 'An error occurred while sending your email.',
    autoReplySubject: 'Message received — Arslan Görkem Şimşek',
    autoReplyBody: (name: string) =>
      `Hi ${name},\n\nThanks for reaching out! Your message has landed in my inbox and I’ll get back to you soon.\n\nBest,\nArslan Görkem Şimşek\nhttps://arslangorkemsimsek.com.tr`,
  },
} as const;

function corsHeaders(origin: string, allowedOrigin: string): HeadersInit {
  const isAllowed = origin === allowedOrigin || origin.startsWith('http://localhost:');
  return {
    'Access-Control-Allow-Origin': isAllowed ? origin : allowedOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin',
  };
}

function jsonResponse(body: Record<string, unknown>, status: number, headers: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const record = ipHits.get(ip);
  if (!record || now > record.resetAt) {
    ipHits.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (record.count >= RATE_LIMIT_MAX) return false;
  record.count += 1;
  return true;
}

async function verifyTurnstile(secret: string, token: string, ip: string): Promise<boolean> {
  const form = new URLSearchParams({ secret, response: token, remoteip: ip });
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: form,
  });
  const data = (await res.json()) as { success?: boolean };
  return Boolean(data.success);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapEmailLayout(title: string, bodyHtml: string, footerText: string): string {
  return `<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#fdfbf7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18181b;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#fdfbf7;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#ffffff;border:2.5px solid #18181b;border-radius:20px;box-shadow:6px 6px 0 #18181b;overflow:hidden;">
          <tr>
            <td style="padding:22px 26px;background-color:#111115;border-bottom:2.5px solid #18181b;">
              <table role="presentation" cellspacing="0" cellpadding="0">
                <tr>
                  <td style="background-color:#facc15;color:#18181b;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:900;font-size:14px;padding:6px 10px;border-radius:8px;border:2px solid #18181b;">&lt;/&gt;</td>
                  <td style="padding-left:12px;color:#fafafa;font-weight:800;font-size:16px;letter-spacing:-0.01em;">Arslan Görkem Şimşek</td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:26px;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:16px 26px;background-color:#f4efe6;border-top:2px solid #18181b;font-size:12px;color:#52525b;text-align:center;">
              ${footerText}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildOwnerEmailHtml(params: {
  name: string;
  email: string;
  subject: string;
  message: string;
  locale: 'tr' | 'en';
  ip: string;
}): string {
  const safeName = escapeHtml(params.name);
  const safeEmail = escapeHtml(params.email);
  const safeSubject = escapeHtml(params.subject);
  const safeMessage = escapeHtml(params.message).replace(/\n/g, '<br />');

  const body = `
    <p style="margin:0 0 6px;font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#52525b;">Yeni İletişim Formu Mesajı</p>
    <h1 style="margin:0 0 18px;font-size:21px;line-height:1.3;color:#18181b;">${safeSubject}</h1>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4efe6;border:2px solid #18181b;border-radius:12px;margin-bottom:20px;">
      <tr>
        <td style="padding:12px 16px;font-size:14px;line-height:1.7;">
          <strong>Gönderen:</strong> ${safeName}<br />
          <strong>E-posta:</strong> <a href="mailto:${safeEmail}" style="color:#18181b;text-decoration:underline;">${safeEmail}</a><br />
          <strong>Dil / IP:</strong> ${params.locale.toUpperCase()} &bull; ${escapeHtml(params.ip)}
        </td>
      </tr>
    </table>
    <div style="padding:16px 18px;background-color:#ffffff;border:2px solid #18181b;border-radius:12px;font-size:15px;line-height:1.65;color:#18181b;margin-bottom:22px;">
      ${safeMessage}
    </div>
    <a href="mailto:${safeEmail}?subject=${encodeURIComponent(`Re: ${params.subject}`)}" style="display:inline-block;padding:11px 22px;background-color:#facc15;color:#18181b;font-weight:800;font-size:14px;text-decoration:none;border:2px solid #18181b;border-radius:999px;">Doğrudan Yanıtla &rarr;</a>
  `;

  return wrapEmailLayout(
    `[${params.locale.toUpperCase()}] ${params.subject}`,
    body,
    'Bu bildirim <a href="https://arslangorkemsimsek.com.tr" style="color:#18181b;font-weight:700;">arslangorkemsimsek.com.tr</a> iletişim formu üzerinden gönderildi.'
  );
}

function buildAutoReplyHtml(name: string, locale: 'tr' | 'en'): string {
  const safeName = escapeHtml(name);
  if (locale === 'en') {
    const body = `
      <p style="margin:0 0 8px;font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#059669;">Message Received</p>
      <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#18181b;">Hi ${safeName}! 👋</h1>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#3f3f46;">
        Thanks for reaching out — I’ve received your message and will get back to you as soon as I can.
      </p>
      <p style="margin:0 0 22px;font-size:15px;line-height:1.65;color:#3f3f46;">
        Best regards,<br />
        <strong style="color:#18181b;">Arslan Görkem Şimşek</strong>
      </p>
      <a href="https://arslangorkemsimsek.com.tr/en/" style="display:inline-block;padding:11px 22px;background-color:#38bdf8;color:#18181b;font-weight:800;font-size:14px;text-decoration:none;border:2px solid #18181b;border-radius:999px;">Visit Website &rarr;</a>
    `;
    return wrapEmailLayout(
      'I received your message!',
      body,
      'You received this automated confirmation from <a href="https://arslangorkemsimsek.com.tr/en/" style="color:#18181b;font-weight:700;">arslangorkemsimsek.com.tr</a>.'
    );
  }

  const body = `
    <p style="margin:0 0 8px;font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#059669;">Mesajın Ulaştı</p>
    <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#18181b;">Merhaba ${safeName}! 👋</h1>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#3f3f46;">
      Mesajın bana ulaştı, teşekkürler! En kısa sürede inceleyip sana dönüş yapacağım.
    </p>
    <p style="margin:0 0 22px;font-size:15px;line-height:1.65;color:#3f3f46;">
      Sevgiler,<br />
      <strong style="color:#18181b;">Arslan Görkem Şimşek</strong>
    </p>
    <a href="https://arslangorkemsimsek.com.tr" style="display:inline-block;padding:11px 22px;background-color:#facc15;color:#18181b;font-weight:800;font-size:14px;text-decoration:none;border:2px solid #18181b;border-radius:999px;">Siteye Dön &rarr;</a>
  `;
  return wrapEmailLayout(
    'Mesajın ulaştı!',
    body,
    'Bu otomatik onay mesajı <a href="https://arslangorkemsimsek.com.tr" style="color:#18181b;font-weight:700;">arslangorkemsimsek.com.tr</a> iletişim formu üzerinden gönderildi.'
  );
}

async function sendResendEmail(
  apiKey: string,
  payload: { from: string; to: string[]; reply_to?: string; subject: string; text: string; html?: string }
): Promise<boolean> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  return res.ok;
}

const ALLOWED_GAMES: Record<string, { kvKey: string; maxScore: number }> = {
  snake: { kvKey: 'snake:top10', maxScore: 5000 },
  breakout: { kvKey: 'breakout:top10', maxScore: 50000 },
};

function resolveGame(raw: string | null | undefined) {
  const key = (raw || 'snake').toLowerCase();
  return ALLOWED_GAMES[key] ?? null;
}

async function handleLeaderboard(request: Request, env: Env, headers: HeadersInit, ip: string): Promise<Response> {
  if (!env.LEADERBOARD_KV) {
    return jsonResponse({ scores: [] }, 200, headers);
  }

  const url = new URL(request.url);

  if (request.method === 'GET') {
    const gameCfg = resolveGame(url.searchParams.get('game'));
    if (!gameCfg) return jsonResponse({ error: 'Unknown game' }, 400, headers);

    const raw = await env.LEADERBOARD_KV.get(gameCfg.kvKey);
    const scores: LeaderboardEntry[] = raw ? JSON.parse(raw) : [];
    return jsonResponse({ scores }, 200, headers);
  }

  if (request.method === 'POST') {
    if (!checkRateLimit(ip)) {
      return jsonResponse({ error: 'Too many requests' }, 429, headers);
    }

    let body: { name?: string; score?: number; game?: string };
    try {
      body = (await request.json()) as { name?: string; score?: number; game?: string };
    } catch {
      return jsonResponse({ error: 'Invalid JSON' }, 400, headers);
    }

    const gameCfg = resolveGame(body.game ?? url.searchParams.get('game'));
    if (!gameCfg) return jsonResponse({ error: 'Unknown game' }, 400, headers);

    const name = (body.name || '')
      .replace(/[^\p{L}\p{N}_\- ]/gu, '')
      .trim()
      .slice(0, 16);
    const score = Number(body.score);

    if (!name || !Number.isInteger(score) || score <= 0 || score > gameCfg.maxScore || score % 10 !== 0) {
      return jsonResponse({ error: 'Invalid score submission' }, 400, headers);
    }

    const raw = await env.LEADERBOARD_KV.get(gameCfg.kvKey);
    const scores: LeaderboardEntry[] = raw ? JSON.parse(raw) : [];
    scores.push({
      id: crypto.randomUUID(),
      name,
      score,
      date: new Date().toISOString().slice(0, 10),
    });
    scores.sort((a, b) => b.score - a.score);
    const top10 = scores.slice(0, 10);

    await env.LEADERBOARD_KV.put(gameCfg.kvKey, JSON.stringify(top10));
    return jsonResponse({ scores: top10 }, 200, headers);
  }

  if (request.method === 'DELETE') {
    const auth = request.headers.get('Authorization') || '';
    if (!env.ADMIN_SECRET || auth !== `Bearer ${env.ADMIN_SECRET}`) {
      return jsonResponse({ error: 'Unauthorized' }, 401, headers);
    }

    const gameCfg = resolveGame(url.searchParams.get('game'));
    if (!gameCfg) return jsonResponse({ error: 'Unknown game' }, 400, headers);

    const id = url.searchParams.get('id');
    const name = url.searchParams.get('name')?.trim().toLowerCase();
    const clearAll = url.searchParams.get('all') === 'true';

    if (clearAll) {
      await env.LEADERBOARD_KV.put(gameCfg.kvKey, JSON.stringify([]));
      return jsonResponse({ scores: [] }, 200, headers);
    }

    if (!id && !name) {
      return jsonResponse({ error: 'Provide ?id=..., ?name=... or ?all=true' }, 400, headers);
    }

    const raw = await env.LEADERBOARD_KV.get(gameCfg.kvKey);
    const scores: LeaderboardEntry[] = raw ? JSON.parse(raw) : [];
    const filtered = scores.filter((entry) => {
      if (id && entry.id === id) return false;
      if (name && entry.name.toLowerCase() === name) return false;
      return true;
    });

    await env.LEADERBOARD_KV.put(gameCfg.kvKey, JSON.stringify(filtered));
    return jsonResponse({ scores: filtered }, 200, headers);
  }

  return jsonResponse({ error: 'Method Not Allowed' }, 405, headers);
}

async function handleCoffee(request: Request, env: Env, headers: HeadersInit, ip: string): Promise<Response> {
  if (!env.LEADERBOARD_KV) {
    return jsonResponse({ today: 0, total: 0 }, 200, headers);
  }

  const url = new URL(request.url);
  const todayDate = getIstanbulDate();

  if (url.pathname === '/coffee/logs') {
    const auth = request.headers.get('Authorization') || '';
    if (!env.ADMIN_SECRET || auth !== `Bearer ${env.ADMIN_SECRET}`) {
      return jsonResponse({ error: 'Unauthorized' }, 401, headers);
    }
    const rawLogs = await env.LEADERBOARD_KV.get(COFFEE_LOGS_KEY);
    const logs: CoffeeLog[] = rawLogs ? JSON.parse(rawLogs) : [];
    return jsonResponse({ count: logs.length, logs }, 200, headers);
  }

  const rawStats = await env.LEADERBOARD_KV.get(COFFEE_STATS_KEY);
  const current: CoffeeStats = rawStats
    ? JSON.parse(rawStats)
    : { todayDate, today: 0, total: 0 };

  if (current.todayDate !== todayDate) {
    current.todayDate = todayDate;
    current.today = 0;
  }

  if (request.method === 'GET') {
    return jsonResponse({ today: current.today, total: current.total }, 200, headers);
  }

  if (request.method === 'POST') {
    if (!checkRateLimit(ip)) {
      return jsonResponse({ error: 'Too many requests' }, 429, headers);
    }

    let nickname = '';
    try {
      const body = (await request.json()) as { nickname?: string };
      nickname = (body.nickname || '')
        .replace(/[^\p{L}\p{N}_\- ]/gu, '')
        .trim()
        .slice(0, 16);
    } catch {
      // optional body
    }

    current.today += 1;
    current.total += 1;
    await env.LEADERBOARD_KV.put(COFFEE_STATS_KEY, JSON.stringify(current));

    const cf = (request as Request & { cf?: { country?: string; city?: string } }).cf;
    const logEntry: CoffeeLog = {
      at: new Date().toISOString(),
      ip,
      country: cf?.country || 'unknown',
      city: cf?.city || 'unknown',
      nickname: nickname || '-',
    };

    const rawLogs = await env.LEADERBOARD_KV.get(COFFEE_LOGS_KEY);
    const logs: CoffeeLog[] = rawLogs ? JSON.parse(rawLogs) : [];
    logs.unshift(logEntry);
    await env.LEADERBOARD_KV.put(COFFEE_LOGS_KEY, JSON.stringify(logs.slice(0, 200)));

    return jsonResponse({ today: current.today, total: current.total }, 200, headers);
  }

  return jsonResponse({ error: 'Method Not Allowed' }, 405, headers);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('Origin') || '';
    const headers = corsHeaders(origin, env.ALLOWED_ORIGIN);
    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    if (url.pathname === '/leaderboard') {
      return handleLeaderboard(request, env, headers, ip);
    }

    if (url.pathname === '/coffee' || url.pathname === '/coffee/logs') {
      return handleCoffee(request, env, headers, ip);
    }

    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Method Not Allowed' }, 405, headers);
    }

    let payload: ContactPayload;
    try {
      payload = (await request.json()) as ContactPayload;
    } catch {
      return jsonResponse({ error: 'Invalid JSON' }, 400, headers);
    }

    const locale = payload.locale === 'en' ? 'en' : 'tr';
    const msg = MESSAGES[locale];

    // Honeypot: silently succeed for bots
    if (payload.website && payload.website.trim().length > 0) {
      return jsonResponse({ ok: true }, 200, headers);
    }

    if (!checkRateLimit(ip)) {
      return jsonResponse({ error: msg.rateLimited }, 429, headers);
    }

    const name = (payload.name || '').trim();
    const email = (payload.email || '').trim();
    const subject = (payload.subject || '').trim();
    const message = (payload.message || '').trim();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    if (
      name.length < 2 ||
      name.length > 100 ||
      !emailRegex.test(email) ||
      subject.length < 2 ||
      subject.length > 150 ||
      message.length < 10 ||
      message.length > 3000
    ) {
      return jsonResponse({ error: msg.invalidInput }, 400, headers);
    }

    if (env.TURNSTILE_SECRET_KEY) {
      const token = (payload.turnstileToken || '').trim();
      const valid = token ? await verifyTurnstile(env.TURNSTILE_SECRET_KEY, token, ip) : false;
      if (!valid) {
        return jsonResponse({ error: msg.turnstileFailed }, 403, headers);
      }
    }

    const ownerSent = await sendResendEmail(env.RESEND_API_KEY, {
      from: env.FROM_EMAIL,
      to: [env.TO_EMAIL],
      reply_to: email,
      subject: `[${locale.toUpperCase()}] ${subject}`,
      text: `Ad: ${name}\nE-posta: ${email}\nDil: ${locale}\nIP: ${ip}\n\n${message}`,
      html: buildOwnerEmailHtml({ name, email, subject, message, locale, ip }),
    });

    if (!ownerSent) {
      return jsonResponse({ error: msg.sendFailed }, 502, headers);
    }

    await sendResendEmail(env.RESEND_API_KEY, {
      from: env.FROM_EMAIL,
      to: [email],
      subject: msg.autoReplySubject,
      text: msg.autoReplyBody(name),
      html: buildAutoReplyHtml(name, locale),
    });

    return jsonResponse({ ok: true }, 200, headers);
  },
};
