const crypto = require('crypto');

const SERVER_SECRET = process.env.DESMOS_SECRET_KEY;

// Fix 2: Frontend mein koi key nahi rahegi. Code -> License Key mapping sirf yahaan hai.
const TRIGGER_CODE_MAP = {
  '1001': 'DESMOS-1001',
  '2002': 'DESMOS-2002'
};

// Fix 4: Production ke liye baad mein ise Upstash Redis / Supabase se replace karein.
// Filhaal yahaan aap manually device ID bind kar sakte hain ya null chhod sakte hain.
const VALID_LICENSES = {
  'DESMOS-1001': null,
  'DESMOS-2002': 'android_id_example_123'
};

function createSignedToken(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto
    .createHmac('sha256', SERVER_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');
  return `${header}.${body}.${signature}`;
}

module.exports = function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, message: 'Method not allowed' });
  }

  if (!SERVER_SECRET) {
    return res.status(500).json({ ok: false, message: 'Server secret configured nahi hai' });
  }

  const { code, deviceId } = req.body || {};

  if (!code || !deviceId) {
    return res.status(400).json({ ok: false, message: 'Code aur Device ID zaroori hain' });
  }

  const licenseKey = TRIGGER_CODE_MAP[String(code).trim()];
  if (!licenseKey || !(licenseKey in VALID_LICENSES)) {
    return res.status(401).json({ ok: false, message: 'Invalid code' });
  }

  const boundDevice = VALID_LICENSES[licenseKey];
  if (boundDevice && boundDevice !== deviceId) {
    return res.status(403).json({ ok: false, message: 'Ye key dusre device se link hai' });
  }

  // 30 din ki validity
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: licenseKey,
    did: deviceId,
    iat: now,
    exp: now + 30 * 24 * 60 * 60
  };

  const token = createSignedToken(payload);

  return res.status(200).json({
    ok: true,
    token,
    expiresAt: payload.exp
  });
};
