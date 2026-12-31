require('dotenv').config();
const crypto = require('crypto');
const express = require('express');
const path = require('path');
const { Resend } = require('resend');

const app = express();
app.use(express.json({ limit: '5mb' }));

const resend = new Resend(process.env.RESEND_API_KEY);
const isProduction = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
const COOKIE_NAME = 'levi_mailer_auth';
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-fallback-secret-change-in-env';

// In-memory campaign history (for current warm container)
const campaignHistory = [];

// ---- Stateless Signed Cookie Helpers (Vercel-safe) ----
function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyToken(token) {
  if (!token || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(data).digest('base64url');
  if (sig.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;

  try {
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (parsed.exp && Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader = '') {
  return cookieHeader.split(';').reduce((acc, pair) => {
    const idx = pair.indexOf('=');
    if (idx === -1) return acc;
    const key = pair.slice(0, idx).trim();
    const val = decodeURIComponent(pair.slice(idx + 1).trim());
    acc[key] = val;
    return acc;
  }, {});
}

function safeEqual(a = '', b = '') {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function requireAuth(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const session = verifyToken(cookies[COOKIE_NAME]);
  if (session && session.authenticated) {
    req.user = session.user;
    return next();
  }
  if (req.path.startsWith('/api/')) {
    return res.status(401).json({ error: 'Unauthorized. Please log in.' });
  }
  return res.redirect('/login.html');
}

// ---- Auth Routes ----
app.post('/api/login', (req, res) => {
  const { email, password } = req.body || {};
  const validEmail = process.env.ADMIN_EMAIL || '';
  const validPassword = process.env.ADMIN_PASSWORD || '';

  if (!validEmail || !validPassword) {
    return res.status(500).json({ error: 'Server admin credentials are not configured.' });
  }

  const emailOk = safeEqual(String(email || '').trim().toLowerCase(), validEmail.trim().toLowerCase());
  const passOk = safeEqual(password || '', validPassword);

  if (!emailOk || !passOk) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }

  const token = signToken({
    authenticated: true,
    user: validEmail,
    exp: Date.now() + 1000 * 60 * 60 * 12, // 12 hours
  });

  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=43200${isProduction ? '; Secure' : ''}`
  );
  return res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${isProduction ? '; Secure' : ''}`
  );
  return res.json({ ok: true });
});

// ---- Page Routes ----
app.get('/login.html', (req, res) => {
  const cookies = parseCookies(req.headers.cookie);
  if (verifyToken(cookies[COOKIE_NAME])) return res.redirect('/');
  return res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get('/', requireAuth, (req, res) => {
  return res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/index.html', requireAuth, (req, res) => {
  return res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// ---- Email Helpers ----
function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatBodyHtml(message) {
  return String(message || '')
    .split(/\n\s*\n/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map(
      (para) =>
        `<p style="margin:0 0 16px;font-size:15px;color:#1f2937;">${escapeHtml(para).replace(/\n/g, '<br>')}</p>`
    )
    .join('\n    ');
}

function buildEmailHtml({
  brandName,
  bannerUrl,
  logoUrl,
  greeting,
  intro,
  message,
  closing,
  footerLogoUrl,
  footerText,
}) {
  const safeBrand = escapeHtml(brandName || 'Levi Crypto');
  const safeBanner = escapeHtml(
    bannerUrl ||
      'https://yt3.googleusercontent.com/o46PCWxoqUqhjfCjGR4MdMk0aYNg2i022TSC7iuBP-5ycdax3IhDkvD-hhUzv7nZ_gzmWf0f=w1707-fcrop64=1,00005a57ffffa5a8-k-c0xffffffff-no-nd-rj'
  );
  const safeLogo = escapeHtml(
    logoUrl ||
      'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcRqa1C389i-jPzYQYQoe5XVUIPizL7O3n-Bai4ucnnt2g&s=10'
  );
  const safeFooterLogo = escapeHtml(
    footerLogoUrl ||
      'https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcRM0v0CpCgxrtqtXgR_0A81sIr128_6uOgIKRotWNk5eA&s=10'
  );
  const safeFooterText = escapeHtml(footerText || 'Official Notice • Levi Crypto on YouTube');

  const greetingHtml = greeting?.trim()
    ? `<p style="margin:0 0 16px;font-size:15px;color:#1f2937;">${escapeHtml(greeting.trim())}</p>`
    : '';
  const introHtml = intro?.trim()
    ? `<p style="margin:0 0 16px;font-size:15px;color:#1f2937;">${escapeHtml(intro.trim()).replace(/\n/g, '<br>')}</p>`
    : '';
  const bodyHtml = formatBodyHtml(message || '');
  const closingHtml = closing?.trim()
    ? `<p style="margin:0;font-size:15px;color:#1f2937;">${escapeHtml(closing.trim()).replace(/\n/g, '<br>')}</p>`
    : '';

  return `<div style="max-width:600px;margin:0 auto;font-family:Arial,Helvetica,sans-serif;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;color:#1f2937;line-height:1.6;">
  <div style="text-align:center;padding:0;background-color:#0b0b0b;background-image:url('${safeBanner}');background-size:cover;background-position:center center;background-repeat:no-repeat;">
    <div style="background-color:rgba(11,11,11,0.55);padding:32px 20px 24px;">
      ${safeLogo ? `<img src="${safeLogo}" alt="${safeBrand} Logo" style="width:92px;height:92px;border-radius:50%;object-fit:cover;border:2px solid #22c55e;display:block;margin:0 auto 10px;">` : ''}
      <div style="font-size:18px;font-weight:bold;color:#ffffff;letter-spacing:0.5px;">${safeBrand}</div>
    </div>
  </div>
  <div style="padding:28px 28px 24px;text-align:center;">
    ${greetingHtml}
    ${introHtml}
    ${bodyHtml}
    ${closingHtml}
  </div>
  <div style="text-align:center;padding:18px 20px 24px;background-color:#f9fafb;border-top:1px solid #e5e7eb;">
    ${safeFooterLogo ? `<img src="${safeFooterLogo}" alt="Footer Logo" style="width:110px;height:auto;display:block;margin:0 auto 8px;">` : ''}
    <p style="margin:0;font-size:12px;color:#6b7280;">${safeFooterText}</p>
  </div>
</div>`;
}

// ---- Protected API Routes ----
app.get('/api/config', requireAuth, (req, res) => {
  res.json({
    defaultFrom: process.env.DEFAULT_FROM || 'Levi Crypto <levicryptoyoutube@supportmails.xyz>',
    defaultReplyTo: process.env.DEFAULT_REPLY_TO || 'levicryptoyoutube@supportmails.xyz',
    apiKeyConfigured: Boolean(
      process.env.RESEND_API_KEY && !process.env.RESEND_API_KEY.includes('your_api_key')
    ),
  });
});

app.get('/api/history', requireAuth, (req, res) => {
  res.json(campaignHistory);
});

app.post('/api/send-bulk', requireAuth, async (req, res) => {
  const {
    from,
    replyTo,
    subject,
    recipients,
    brandName,
    bannerUrl,
    logoUrl,
    greeting,
    intro,
    message,
    closing,
    footerLogoUrl,
    footerText,
  } = req.body;

  if (!Array.isArray(recipients) || recipients.length === 0) {
    return res.status(400).json({ error: 'Please provide at least one valid email address.' });
  }
  if (!subject || !message) {
    return res.status(400).json({ error: 'Subject and email content are required.' });
  }

  const sender = from || process.env.DEFAULT_FROM;
  if (!process.env.RESEND_API_KEY) {
    console.error('[MAIL ERROR] RESEND_API_KEY is missing from environment variables!');
  }

  const html = buildEmailHtml({
    brandName,
    bannerUrl,
    logoUrl,
    greeting,
    intro,
    message,
    closing,
    footerLogoUrl,
    footerText,
  });

  const uniqueRecipients = [...new Set(recipients.map((e) => e.trim().toLowerCase()).filter(Boolean))];
  const results = [];
  const batchSize = 100;

  console.log(`\n[MAIL] Sending "${subject}" from "${sender}" to ${uniqueRecipients.length} recipient(s)...`);

  for (let i = 0; i < uniqueRecipients.length; i += batchSize) {
    const chunk = uniqueRecipients.slice(i, i + batchSize);
    const payload = chunk.map((to) => ({
      from: sender,
      to: [to],
      subject,
      html,
      reply_to: replyTo || process.env.DEFAULT_REPLY_TO,
    }));

    try {
      const response = await resend.batch.send(payload);
      if (response.error) {
        console.error('[RESEND API ERROR]', JSON.stringify(response.error, null, 2));
      }
      const data = response.data?.data || response.data || [];
      chunk.forEach((email, idx) => {
        if (response.error) {
          console.error(`  ✖ Failed: ${email} -> ${response.error.message}`);
        } else {
          console.log(`  ✔ Sent: ${email} (id: ${data[idx]?.id || 'n/a'})`);
        }

        results.push({
          email,
          status: response.error ? 'failed' : 'sent',
          id: data[idx]?.id || null,
          error: response.error?.message || null,
        });
      });
    } catch (err) {
      console.error('[NETWORK / SDK ERROR]', err);
      chunk.forEach((email) => {
        results.push({
          email,
          status: 'failed',
          id: null,
          error: err.message || 'Unknown error',
        });
      });
    }
  }

  const sentCount = results.filter((r) => r.status === 'sent').length;
  const failedCount = results.filter((r) => r.status === 'failed').length;

  const logEntry = {
    id: `cmp_${Date.now()}`,
    subject,
    total: uniqueRecipients.length,
    sent: sentCount,
    failed: failedCount,
    results,
  };

  campaignHistory.unshift(logEntry);
  res.json(logEntry);
});

// Run locally, export app for Vercel serverless
if (!process.env.VERCEL) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`Levi Crypto Mailer Dashboard running at http://localhost:${PORT}`);
  });
}

module.exports = app;