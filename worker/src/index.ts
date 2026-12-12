/// <reference types="@cloudflare/workers-types" />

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
  page?: string;
  referer?: string;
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

interface VisitorMeta {
  ip: string;
  country: string;
  city: string;
  region: string;
  colo: string;
  timezone: string;
  isp: string;
  httpProtocol: string;
  tlsVersion: string;
  ua: string;
  acceptLanguage: string;
  page: string;
  referer: string;
}

interface CoffeeLog extends VisitorMeta {
  at: string;
  nickname: string;
}

interface ActivityEvent extends VisitorMeta {
  at: string;
  type: 'contact' | 'cv' | 'score' | 'visit';
  locale?: string;
  email?: string;
  name?: string;
  game?: string;
  score?: number;
  nickname?: string;
}

type CfProperties = {
  country?: string;
  city?: string;
  region?: string;
  colo?: string;
  timezone?: string;
  asOrganization?: string;
  httpProtocol?: string;
  tlsVersion?: string;
};

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 8;
const COFFEE_RATE_LIMIT_MAX = 60;
const COFFEE_STATS_KEY = 'coffee:stats';
const COFFEE_LOGS_KEY = 'coffee:logs';
const CONTACT_EVENTS_KEY = 'events:contact';
const CV_EVENTS_KEY = 'events:cv';
const SCORE_EVENTS_KEY = 'events:score';
const VISIT_EVENTS_KEY = 'events:visit';
const ipHits = new Map<string, { count: number; resetAt: number }>();
const coffeeHits = new Map<string, { count: number; resetAt: number }>();
const visitHits = new Map<string, { count: number; resetAt: number }>();

function cleanText(value: string | null | undefined, max = 300): string {
  return (value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function extractVisitorMeta(
  request: Request,
  ip: string,
  extras?: { page?: string; referer?: string }
): VisitorMeta {
  const cf = (request as Request & { cf?: CfProperties }).cf;
  // Prefer client-sent landing referrer. Do not fall back to the Fetch Referer header —
  // that is usually just the page making the API call, not the traffic source.
  const referer = cleanText(extras?.referer, 400);
  return {
    ip,
    country: cf?.country || 'unknown',
    city: cf?.city || 'unknown',
    region: cf?.region || 'unknown',
    colo: cf?.colo || 'unknown',
    timezone: cf?.timezone || 'unknown',
    isp: cf?.asOrganization || 'unknown',
    httpProtocol: cf?.httpProtocol || 'unknown',
    tlsVersion: cf?.tlsVersion || 'unknown',
    ua: cleanText(request.headers.get('User-Agent'), 220) || 'unknown',
    acceptLanguage: cleanText(request.headers.get('Accept-Language'), 80) || 'unknown',
    page: cleanText(extras?.page, 200) || 'unknown',
    referer: referer || 'direct',
  };
}

function formatVisitorMetaText(meta: VisitorMeta): string {
  return [
    `Sayfa: ${meta.page}`,
    `Geliş kaynağı: ${meta.referer}`,
    `Konum: ${meta.city}, ${meta.region}, ${meta.country}`,
    `ISP: ${meta.isp}`,
    `CF colo: ${meta.colo}`,
    `TZ: ${meta.timezone}`,
    `HTTP/TLS: ${meta.httpProtocol} / ${meta.tlsVersion}`,
    `Dil: ${meta.acceptLanguage}`,
    `UA: ${meta.ua}`,
    `IP: ${meta.ip}`,
  ].join('\n');
}

function formatVisitorMetaHtml(meta: VisitorMeta): string {
  return `
    <strong>Sayfa:</strong> ${escapeHtml(meta.page)}<br />
    <strong>Geliş kaynağı:</strong> ${escapeHtml(meta.referer)}<br />
    <strong>Konum:</strong> ${escapeHtml(`${meta.city}, ${meta.region}, ${meta.country}`)}<br />
    <strong>ISP:</strong> ${escapeHtml(meta.isp)}<br />
    <strong>CF colo / TZ:</strong> ${escapeHtml(meta.colo)} &bull; ${escapeHtml(meta.timezone)}<br />
    <strong>HTTP / TLS:</strong> ${escapeHtml(meta.httpProtocol)} / ${escapeHtml(meta.tlsVersion)}<br />
    <strong>Accept-Language:</strong> ${escapeHtml(meta.acceptLanguage)}<br />
    <strong>UA:</strong> ${escapeHtml(meta.ua)}<br />
    <strong>IP:</strong> ${escapeHtml(meta.ip)}
  `;
}

function checkVisitRateLimit(ip: string): boolean {
  const now = Date.now();
  const record = visitHits.get(ip);
  if (!record || now > record.resetAt) {
    visitHits.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (record.count >= 3) return false;
  record.count += 1;
  return true;
}

async function handleVisit(
  request: Request,
  env: Env,
  headers: HeadersInit,
  ip: string
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method Not Allowed' }, 405, headers);
  }
  if (!checkVisitRateLimit(ip)) {
    return jsonResponse({ ok: true, limited: true }, 200, headers);
  }

  let page = '';
  let referer = '';
  try {
    const body = (await request.json()) as { page?: string; referer?: string };
    page = body.page || '';
    referer = body.referer || '';
  } catch {
    // optional body
  }

  const meta = extractVisitorMeta(request, ip, { page, referer });
  await pushEvent(
    env,
    VISIT_EVENTS_KEY,
    {
      ...meta,
      at: new Date().toISOString(),
      type: 'visit',
    },
    300
  );

  return jsonResponse({ ok: true }, 200, headers);
}

async function pushEvent(env: Env, key: string, event: ActivityEvent, limit = 100): Promise<void> {
  if (!env.LEADERBOARD_KV) return;
  const raw = await env.LEADERBOARD_KV.get(key);
  const events: ActivityEvent[] = raw ? JSON.parse(raw) : [];
  events.unshift(event);
  await env.LEADERBOARD_KV.put(key, JSON.stringify(events.slice(0, limit)));
}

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

function checkCoffeeRateLimit(ip: string): boolean {
  const now = Date.now();
  const record = coffeeHits.get(ip);
  if (!record || now > record.resetAt) {
    coffeeHits.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return true;
  }
  if (record.count >= COFFEE_RATE_LIMIT_MAX) return false;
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
  meta: VisitorMeta;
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
          <strong>Dil:</strong> ${params.locale.toUpperCase()}<br />
          ${formatVisitorMetaHtml(params.meta)}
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

const ALLOWED_GAMES: Record<string, { kvKey: string; maxScore: number; label: string }> = {
  snake: { kvKey: 'snake:top10', maxScore: 5000, label: '🐍 Snake' },
  breakout: { kvKey: 'breakout:top10', maxScore: 50000, label: '🧱 Breakout' },
};

function resolveGame(raw: string | null | undefined) {
  const key = (raw || 'snake').toLowerCase();
  return ALLOWED_GAMES[key] ? { key, ...ALLOWED_GAMES[key] } : null;
}

async function signDeleteToken(secret: string, game: string, id: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${game}:${id}`));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function buildScoreEmailHtml(params: {
  gameLabel: string;
  name: string;
  score: number;
  rank: number | null;
  date: string;
  deleteUrl: string;
  meta: VisitorMeta;
}): string {
  const safeName = escapeHtml(params.name);
  const rankBadge = params.rank ? `#${params.rank} (Top 10)` : 'Top 10 dışı';
  const deleteBlock = params.deleteUrl
    ? `<a href="${escapeHtml(params.deleteUrl)}" style="display:inline-block;padding:12px 22px;background-color:#f43f5e;color:#ffffff;font-weight:800;font-size:14px;text-decoration:none;border:2px solid #18181b;border-radius:999px;">🗑 Bu Skoru Sil</a>`
    : '';

  const body = `
    <p style="margin:0 0 6px;font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#52525b;">Yeni Skor Kaydedildi</p>
    <h1 style="margin:0 0 18px;font-size:22px;line-height:1.3;color:#18181b;">${escapeHtml(params.gameLabel)} &mdash; ${params.score} Puan</h1>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4efe6;border:2px solid #18181b;border-radius:12px;margin-bottom:22px;">
      <tr>
        <td style="padding:14px 18px;font-size:14px;line-height:1.8;">
          <strong>Oyun:</strong> ${escapeHtml(params.gameLabel)}<br />
          <strong>Rumuz:</strong> ${safeName}<br />
          <strong>Skor:</strong> ${params.score} (${rankBadge})<br />
          <strong>Tarih:</strong> ${escapeHtml(params.date)}<br />
          ${formatVisitorMetaHtml(params.meta)}
        </td>
      </tr>
    </table>
    ${deleteBlock}
  `;

  return wrapEmailLayout(
    `Yeni Skor: ${params.name} (${params.score})`,
    body,
    'Rumuz uygunsuzsa yukarıdaki butona tek tıkla skoru <a href="https://arslangorkemsimsek.com.tr/kendini-kanitla/" style="color:#18181b;font-weight:700;">skor tablosundan</a> silebilirsin.'
  );
}

async function handleLeaderboardDeleteLink(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const gameCfg = resolveGame(url.searchParams.get('game'));
  const id = (url.searchParams.get('id') || '').trim();
  const sig = (url.searchParams.get('sig') || '').trim();

  const htmlPage = (title: string, desc: string, ok: boolean) =>
    new Response(
      wrapEmailLayout(
        title,
        `<p style="margin:0 0 8px;font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:${ok ? '#059669' : '#e11d48'};">${ok ? 'Moderasyon' : 'Hata'}</p>
         <h1 style="margin:0 0 12px;font-size:22px;color:#18181b;">${escapeHtml(title)}</h1>
         <p style="margin:0 0 20px;font-size:15px;color:#3f3f46;">${escapeHtml(desc)}</p>
         <a href="https://arslangorkemsimsek.com.tr/kendini-kanitla/" style="display:inline-block;padding:10px 20px;background-color:#facc15;color:#18181b;font-weight:800;font-size:14px;text-decoration:none;border:2px solid #18181b;border-radius:999px;">Oyunlara Dön &rarr;</a>`,
        'arslangorkemsimsek.com.tr skor moderasyonu'
      ),
      { status: ok ? 200 : 403, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );

  if (!env.LEADERBOARD_KV || !env.ADMIN_SECRET || !gameCfg || !id || !sig) {
    return htmlPage('Geçersiz Bağlantı', 'Silme bağlantısı eksik veya yetkisiz.', false);
  }

  const expected = await signDeleteToken(env.ADMIN_SECRET, gameCfg.key, id);
  if (sig !== expected) {
    return htmlPage('Yetkisiz İşlem', 'İmza doğrulanamadı, skor silinmedi.', false);
  }

  const raw = await env.LEADERBOARD_KV.get(gameCfg.kvKey);
  const scores: LeaderboardEntry[] = raw ? JSON.parse(raw) : [];
  const before = scores.length;
  const filtered = scores.filter((entry) => entry.id !== id);

  if (filtered.length === before) {
    return htmlPage('Skor Bulunamadı', 'Bu skor zaten daha önce silinmiş veya Top 10 dışına düşmüş.', true);
  }

  await env.LEADERBOARD_KV.put(gameCfg.kvKey, JSON.stringify(filtered));
  return htmlPage('Skor Silindi ✓', `${gameCfg.label} skor tablosundan ilgili kayıt başarıyla kaldırıldı.`, true);
}

async function handleLeaderboard(
  request: Request,
  env: Env,
  headers: HeadersInit,
  ip: string,
  ctx: ExecutionContext
): Promise<Response> {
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

    let body: { name?: string; score?: number; game?: string; page?: string; referer?: string };
    try {
      body = (await request.json()) as {
        name?: string;
        score?: number;
        game?: string;
        page?: string;
        referer?: string;
      };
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

    const meta = extractVisitorMeta(request, ip, { page: body.page, referer: body.referer });
    const raw = await env.LEADERBOARD_KV.get(gameCfg.kvKey);
    const scores: LeaderboardEntry[] = raw ? JSON.parse(raw) : [];
    const entryId = crypto.randomUUID();
    const entryDate = new Date().toISOString().slice(0, 10);
    scores.push({
      id: entryId,
      name,
      score,
      date: entryDate,
    });
    scores.sort((a, b) => b.score - a.score);
    const top10 = scores.slice(0, 10);

    await env.LEADERBOARD_KV.put(gameCfg.kvKey, JSON.stringify(top10));
    ctx.waitUntil(
      pushEvent(env, SCORE_EVENTS_KEY, {
        ...meta,
        at: new Date().toISOString(),
        type: 'score',
        game: gameCfg.key,
        score,
        nickname: name,
      })
    );

    if (env.RESEND_API_KEY && env.TO_EMAIL) {
      const rankIdx = top10.findIndex((s) => s.id === entryId);
      const rank = rankIdx >= 0 ? rankIdx + 1 : null;
      const deleteUrl = env.ADMIN_SECRET
        ? `${url.origin}/leaderboard/delete?game=${encodeURIComponent(gameCfg.key)}&id=${encodeURIComponent(entryId)}&sig=${await signDeleteToken(env.ADMIN_SECRET, gameCfg.key, entryId)}`
        : '';

      ctx.waitUntil(
        sendResendEmail(env.RESEND_API_KEY, {
          from: env.FROM_EMAIL,
          to: [env.TO_EMAIL],
          subject: `[Skor] ${gameCfg.label} — ${name}: ${score}`,
          text: `Oyun: ${gameCfg.label}\nRumuz: ${name}\nSkor: ${score}\n${formatVisitorMetaText(meta)}\n${deleteUrl ? `\nBu skoru sil: ${deleteUrl}` : ''}`,
          html: buildScoreEmailHtml({
            gameLabel: gameCfg.label,
            name,
            score,
            rank,
            date: entryDate,
            deleteUrl,
            meta,
          }),
        })
      );
    }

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

async function handleCoffee(
  request: Request,
  env: Env,
  headers: HeadersInit,
  ip: string,
  ctx: ExecutionContext
): Promise<Response> {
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
    if (!checkCoffeeRateLimit(ip)) {
      return jsonResponse({ error: 'Too many requests' }, 429, headers);
    }

    let nickname = '';
    let page = '';
    let referer = '';
    try {
      const body = (await request.json()) as { nickname?: string; page?: string; referer?: string };
      nickname = (body.nickname || '')
        .replace(/[^\p{L}\p{N}_\- ]/gu, '')
        .trim()
        .slice(0, 16);
      page = body.page || '';
      referer = body.referer || '';
    } catch {
      // optional body
    }

    current.today += 1;
    current.total += 1;
    await env.LEADERBOARD_KV.put(COFFEE_STATS_KEY, JSON.stringify(current));

    const meta = extractVisitorMeta(request, ip, { page, referer });
    const logEntry: CoffeeLog = {
      ...meta,
      at: new Date().toISOString(),
      nickname: nickname || '-',
    };

    // Log write off the critical path so rapid clicks feel snappy.
    ctx.waitUntil(
      (async () => {
        const rawLogs = await env.LEADERBOARD_KV!.get(COFFEE_LOGS_KEY);
        const logs: CoffeeLog[] = rawLogs ? JSON.parse(rawLogs) : [];
        logs.unshift(logEntry);
        await env.LEADERBOARD_KV!.put(COFFEE_LOGS_KEY, JSON.stringify(logs.slice(0, 200)));
      })()
    );

    return jsonResponse({ today: current.today, total: current.total }, 200, headers);
  }

  return jsonResponse({ error: 'Method Not Allowed' }, 405, headers);
}

function buildCvRequestOwnerHtml(params: {
  email: string;
  locale: 'tr' | 'en';
  meta: VisitorMeta;
}): string {
  const safeEmail = escapeHtml(params.email);
  const body = `
    <p style="margin:0 0 6px;font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#52525b;">Yeni CV Talebi</p>
    <h1 style="margin:0 0 18px;font-size:22px;line-height:1.3;color:#18181b;">Bir ziyaretçi CV istedi</h1>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4efe6;border:2px solid #18181b;border-radius:12px;margin-bottom:22px;">
      <tr>
        <td style="padding:14px 18px;font-size:14px;line-height:1.8;">
          <strong>E-posta:</strong> <a href="mailto:${safeEmail}" style="color:#18181b;text-decoration:underline;">${safeEmail}</a><br />
          <strong>Dil:</strong> ${params.locale.toUpperCase()}<br />
          ${formatVisitorMetaHtml(params.meta)}
        </td>
      </tr>
    </table>
    <a href="mailto:${safeEmail}?subject=${encodeURIComponent('CV — Arslan Görkem Şimşek')}" style="display:inline-block;padding:12px 22px;background-color:#facc15;color:#18181b;font-weight:800;font-size:14px;text-decoration:none;border:2px solid #18181b;border-radius:999px;">CV’yi Bu Adrese Gönder &rarr;</a>
  `;
  return wrapEmailLayout(
    `CV Talebi: ${params.email}`,
    body,
    'Bu bildirim <a href="https://arslangorkemsimsek.com.tr" style="color:#18181b;font-weight:700;">arslangorkemsimsek.com.tr</a> üzerindeki CV talep formu üzerinden geldi.'
  );
}

function buildCvRequestAutoReplyHtml(email: string, locale: 'tr' | 'en'): string {
  if (locale === 'en') {
    const body = `
      <p style="margin:0 0 8px;font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#059669;">CV Request Received</p>
      <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#18181b;">Thanks for your interest!</h1>
      <p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#3f3f46;">
        I received your CV request for <strong>${escapeHtml(email)}</strong>. I’ll send my resume to this address shortly.
      </p>
      <p style="margin:0;font-size:15px;line-height:1.65;color:#3f3f46;">
        Best regards,<br /><strong style="color:#18181b;">Arslan Görkem Şimşek</strong>
      </p>
    `;
    return wrapEmailLayout('CV request received', body, 'Automated confirmation from arslangorkemsimsek.com.tr');
  }

  const body = `
    <p style="margin:0 0 8px;font-size:12px;font-weight:800;letter-spacing:0.06em;text-transform:uppercase;color:#059669;">CV Talebin Alındı</p>
    <h1 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#18181b;">İlgin için teşekkürler!</h1>
    <p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:#3f3f46;">
      <strong>${escapeHtml(email)}</strong> adresine CV talebin ulaştı. Özgeçmişimi en kısa sürede bu adrese göndereceğim.
    </p>
    <p style="margin:0;font-size:15px;line-height:1.65;color:#3f3f46;">
      Sevgiler,<br /><strong style="color:#18181b;">Arslan Görkem Şimşek</strong>
    </p>
  `;
  return wrapEmailLayout('CV talebin alındı', body, 'Bu otomatik onay arslangorkemsimsek.com.tr üzerinden gönderildi.');
}

async function handleCvRequest(
  request: Request,
  env: Env,
  headers: HeadersInit,
  ip: string
): Promise<Response> {
  let payload: { email?: string; website?: string; locale?: string; page?: string; referer?: string };
  try {
    payload = (await request.json()) as {
      email?: string;
      website?: string;
      locale?: string;
      page?: string;
      referer?: string;
    };
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400, headers);
  }

  const locale = payload.locale === 'en' ? 'en' : 'tr';
  const msg = MESSAGES[locale];

  if (payload.website && payload.website.trim().length > 0) {
    return jsonResponse({ ok: true }, 200, headers);
  }

  if (!checkRateLimit(ip)) {
    return jsonResponse({ error: msg.rateLimited }, 429, headers);
  }

  const email = (payload.email || '').trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email) || email.length > 150) {
    return jsonResponse({ error: msg.invalidInput }, 400, headers);
  }

  const meta = extractVisitorMeta(request, ip, { page: payload.page, referer: payload.referer });

  const ownerSent = await sendResendEmail(env.RESEND_API_KEY, {
    from: env.FROM_EMAIL,
    to: [env.TO_EMAIL],
    reply_to: email,
    subject: `[CV Talebi] ${email}`,
    text: `Yeni CV talebi\nE-posta: ${email}\nDil: ${locale}\n${formatVisitorMetaText(meta)}`,
    html: buildCvRequestOwnerHtml({ email, locale, meta }),
  });

  if (!ownerSent) {
    return jsonResponse({ error: msg.sendFailed }, 502, headers);
  }

  await pushEvent(env, CV_EVENTS_KEY, {
    ...meta,
    at: new Date().toISOString(),
    type: 'cv',
    locale,
    email,
  });

  await sendResendEmail(env.RESEND_API_KEY, {
    from: env.FROM_EMAIL,
    to: [email],
    subject: locale === 'en' ? 'CV request received — Arslan Görkem Şimşek' : 'CV talebin alındı — Arslan Görkem Şimşek',
    text:
      locale === 'en'
        ? `Hi,\n\nI received your CV request. I’ll send my resume to ${email} shortly.\n\nBest,\nArslan Görkem Şimşek`
        : `Merhaba,\n\nCV talebin alındı. Özgeçmişimi en kısa sürede ${email} adresine göndereceğim.\n\nSevgiler,\nArslan Görkem Şimşek`,
    html: buildCvRequestAutoReplyHtml(email, locale),
  });

  return jsonResponse({ ok: true }, 200, headers);
}

async function handleInsights(request: Request, env: Env, headers: HeadersInit): Promise<Response> {
  const auth = request.headers.get('Authorization') || '';
  if (!env.ADMIN_SECRET || auth !== `Bearer ${env.ADMIN_SECRET}`) {
    return jsonResponse({ error: 'Unauthorized' }, 401, headers);
  }
  if (!env.LEADERBOARD_KV) {
    return jsonResponse({ error: 'KV not configured' }, 503, headers);
  }

  const [
    coffeeStatsRaw,
    coffeeLogsRaw,
    contactRaw,
    cvRaw,
    scoreRaw,
    visitRaw,
    snakeRaw,
    breakoutRaw,
  ] = await Promise.all([
    env.LEADERBOARD_KV.get(COFFEE_STATS_KEY),
    env.LEADERBOARD_KV.get(COFFEE_LOGS_KEY),
    env.LEADERBOARD_KV.get(CONTACT_EVENTS_KEY),
    env.LEADERBOARD_KV.get(CV_EVENTS_KEY),
    env.LEADERBOARD_KV.get(SCORE_EVENTS_KEY),
    env.LEADERBOARD_KV.get(VISIT_EVENTS_KEY),
    env.LEADERBOARD_KV.get('snake:top10'),
    env.LEADERBOARD_KV.get('breakout:top10'),
  ]);

  const coffeeLogs: CoffeeLog[] = coffeeLogsRaw ? JSON.parse(coffeeLogsRaw) : [];
  const contactEvents: ActivityEvent[] = contactRaw ? JSON.parse(contactRaw) : [];
  const cvEvents: ActivityEvent[] = cvRaw ? JSON.parse(cvRaw) : [];
  const scoreEvents: ActivityEvent[] = scoreRaw ? JSON.parse(scoreRaw) : [];
  const visitEvents: ActivityEvent[] = visitRaw ? JSON.parse(visitRaw) : [];

  const countryCounts: Record<string, number> = {};
  for (const log of visitEvents.slice(0, 200)) {
    const key = log.country || 'unknown';
    countryCounts[key] = (countryCounts[key] || 0) + 1;
  }

  const refererCounts: Record<string, number> = {};
  for (const log of visitEvents.slice(0, 200)) {
    const key = log.referer || 'direct';
    refererCounts[key] = (refererCounts[key] || 0) + 1;
  }

  return jsonResponse(
    {
      generatedAt: new Date().toISOString(),
      coffee: {
        stats: coffeeStatsRaw ? JSON.parse(coffeeStatsRaw) : { today: 0, total: 0 },
        recent: coffeeLogs.slice(0, 30),
      },
      visits: {
        count: visitEvents.length,
        recent: visitEvents.slice(0, 50),
        topCountries: Object.entries(countryCounts)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 15)
          .map(([country, count]) => ({ country, count })),
        topReferers: Object.entries(refererCounts)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 20)
          .map(([referer, count]) => ({ referer, count })),
      },
      leaderboards: {
        snake: snakeRaw ? JSON.parse(snakeRaw) : [],
        breakout: breakoutRaw ? JSON.parse(breakoutRaw) : [],
      },
      recent: {
        contact: contactEvents.slice(0, 20),
        cv: cvEvents.slice(0, 20),
        scores: scoreEvents.slice(0, 20),
      },
    },
    200,
    headers
  );
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const origin = request.headers.get('Origin') || '';
    const headers = corsHeaders(origin, env.ALLOWED_ORIGIN);
    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers });
    }

    if (url.pathname === '/leaderboard/delete' && request.method === 'GET') {
      return handleLeaderboardDeleteLink(request, env);
    }

    if (url.pathname === '/leaderboard') {
      return handleLeaderboard(request, env, headers, ip, ctx);
    }

    if (url.pathname === '/coffee' || url.pathname === '/coffee/logs') {
      return handleCoffee(request, env, headers, ip, ctx);
    }

    if (url.pathname === '/cv-request') {
      if (request.method !== 'POST') {
        return jsonResponse({ error: 'Method Not Allowed' }, 405, headers);
      }
      return handleCvRequest(request, env, headers, ip);
    }

    if (url.pathname === '/visit') {
      return handleVisit(request, env, headers, ip);
    }

    if (url.pathname === '/insights') {
      if (request.method !== 'GET') {
        return jsonResponse({ error: 'Method Not Allowed' }, 405, headers);
      }
      return handleInsights(request, env, headers);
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

    const meta = extractVisitorMeta(request, ip, { page: payload.page, referer: payload.referer });

    const ownerSent = await sendResendEmail(env.RESEND_API_KEY, {
      from: env.FROM_EMAIL,
      to: [env.TO_EMAIL],
      reply_to: email,
      subject: `[${locale.toUpperCase()}] ${subject}`,
      text: `Ad: ${name}\nE-posta: ${email}\nDil: ${locale}\n${formatVisitorMetaText(meta)}\n\n${message}`,
      html: buildOwnerEmailHtml({ name, email, subject, message, locale, meta }),
    });

    if (!ownerSent) {
      return jsonResponse({ error: msg.sendFailed }, 502, headers);
    }

    await pushEvent(env, CONTACT_EVENTS_KEY, {
      ...meta,
      at: new Date().toISOString(),
      type: 'contact',
      locale,
      email,
      name,
    });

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
