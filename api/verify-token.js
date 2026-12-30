const crypto = require('crypto');

const SERVER_SECRET = process.env.DESMOS_SECRET_KEY;

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [header, body, signature] = parts;
  const expectedSig = crypto
    .createHmac('sha256', SERVER_SECRET)
    .update(`${header}.${body}`)
    .digest('base64url');

  // Timing-safe comparison (hacker timing attack se bachne ke liye)
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (!payload.exp || payload.exp < now) return null; // Expired
    return payload;
  } catch {
    return null;
  }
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
    return res.status(500).json({ ok: false, message: 'Server secret missing' });
  }

  const { token, deviceId } = req.body || {};
  const payload = verifyToken(token);

  if (!payload) {
    return res.status(401).json({ ok: false, message: 'Token invalid ya expire ho chuka hai' });
  }

  if (deviceId && payload.did !== deviceId) {
    return res.status(403).json({ ok: false, message: 'Device mismatch' });
  }

  return res.status(200).json({ ok: true, sub: payload.sub, exp: payload.exp });
};
