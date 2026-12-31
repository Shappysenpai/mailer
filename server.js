require('dotenv').config();
const express = require('express');
const path = require('path');
const { Resend } = require('resend');
const crypto = require('crypto');
const session = require('express-session');

const isProduction = process.env.NODE_ENV === 'production';

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const resend = new Resend(process.env.RESEND_API_KEY);

// In-memory campaign history (persists while server runs)
const campaignHistory = [];

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Convert plain text / line breaks into clean email paragraphs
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

// Fully editable HTML template (date/time removed)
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
  
  <!-- Top Center Banner with Channel Logo -->
  <div style="text-align:center;padding:0;background-color:#0b0b0b;background-image:url('${safeBanner}');background-size:cover;background-position:center center;background-repeat:no-repeat;">
    <div style="background-color:rgba(11,11,11,0.55);padding:32px 20px 24px;">
      ${safeLogo ? `<img src="${safeLogo}" alt="${safeBrand} Logo" style="width:92px;height:92px;border-radius:50%;object-fit:cover;border:2px solid #22c55e;display:block;margin:0 auto 10px;">` : ''}
      <div style="font-size:18px;font-weight:bold;color:#ffffff;letter-spacing:0.5px;">${safeBrand}</div>
    </div>
  </div>

  <!-- Center Message Div -->
  <div style="padding:28px 28px 24px;text-align:center;">
    ${greetingHtml}
    ${introHtml}
    ${bodyHtml}
    ${closingHtml}
  </div>

  <!-- Bottom Footer -->
  <div style="text-align:center;padding:18px 20px 24px;background-color:#f9fafb;border-top:1px solid #e5e7eb;">
    ${safeFooterLogo ? `<img src="${safeFooterLogo}" alt="Footer Logo" style="width:110px;height:auto;display:block;margin:0 auto 8px;">` : ''}
    <p style="margin:0;font-size:12px;color:#6b7280;">
      ${safeFooterText}
    </p>
  </div>

</div>`;
}

// Config endpoint for dashboard defaults
app.get('/api/config', (req, res) => {
  res.json({
    defaultFrom: process.env.DEFAULT_FROM || 'Levi Crypto <hello@supportmails.xyz>',
    defaultReplyTo: process.env.DEFAULT_REPLY_TO || 'hello@supportmails.xyz',
    apiKeyConfigured: Boolean(
      process.env.RESEND_API_KEY && !process.env.RESEND_API_KEY.includes('your_api_key')
    ),
  });
});

// History endpoint
app.get('/api/history', (req, res) => {
  res.json(campaignHistory);
});

// Bulk send endpoint
app.post('/api/send-bulk', async (req, res) => {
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

  for (let i = 0; i < uniqueRecipients.length; i += batchSize) {
    const chunk = uniqueRecipients.slice(i, i + batchSize);
    const payload = chunk.map((to) => ({
      from: from || process.env.DEFAULT_FROM,
      to: [to],
      subject,
      html,
      reply_to: replyTo || process.env.DEFAULT_REPLY_TO,
    }));

    try {
      const response = await resend.batch.send(payload);
      const data = response.data?.data || response.data || [];
      chunk.forEach((email, idx) => {
        results.push({
          email,
          status: response.error ? 'failed' : 'sent',
          id: data[idx]?.id || null,
          error: response.error?.message || null,
        });
      });
    } catch (err) {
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


// Required on cloud hosts behind HTTPS reverse proxies (Render, Railway, etc.)
if (isProduction) {
  app.set('trust proxy', 1);
}

app.use(
  session({
    name: 'levi_mailer.sid',
    secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: isProduction, // HTTPS-only cookies in production
      maxAge: 1000 * 60 * 60 * 12, // 12 hours
    },
  })
);

function safeEqual(a = '', b = '') {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function requireAuth(req, res, next) {
  if (req.session && req.session.authenticated) {
    return next();
  }
  if (req.path.startsWith('/api/')) {
    return res.status(401).json({ error: 'Unauthorized. Please log in.' });
  }
  return res.redirect('/login.html');
}

// Public login route
app.post('/api/login', (req, res) => {
  const { email, password } = req.body || {};
  const validEmail = process.env.ADMIN_EMAIL || '';
  const validPassword = process.env.ADMIN_PASSWORD || '';

  if (!validEmail || !validPassword) {
    return res.status(500).json({ error: 'Server admin credentials are not configured in .env.' });
  }

  const emailOk = safeEqual(String(email || '').trim().toLowerCase(), validEmail.trim().toLowerCase());
  const passOk = safeEqual(password || '', validPassword);

  if (!emailOk || !passOk) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }

  req.session.authenticated = true;
  req.session.user = validEmail;
  return res.json({ ok: true });
});

// Logout route
app.post('/api/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('levi_mailer.sid');
    res.json({ ok: true });
  });
});

// Allow login.html publicly, protect index.html (dashboard)
app.get('/login.html', (req, res) => {
  if (req.session && req.session.authenticated) {
    return res.redirect('/');
  }
  return res.sendFile(path.join(__dirname, 'public', 'login.html'));
});

app.get('/', requireAuth, (req, res) => {
  return res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/index.html', requireAuth, (req, res) => {
  return res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Levi Crypto Mailer Dashboard running at http://localhost:${PORT}`);
});