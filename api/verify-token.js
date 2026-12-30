const crypto = require('crypto');

const SECRET_KEY = process.env.DESMOS_SECRET_KEY;

function base64UrlDecode(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  return Buffer.from(str, 'base64').toString('utf8');
}

function base64UrlEncode(buffer) {
  return buffer
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
}

module.exports = (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    return res.status(405).json({ valid: false, error: 'Method not allowed' });
  }

  if (!SECRET_KEY) {
    return res.status(500).json({ valid: false, error: 'Server misconfigured' });
  }

  try {
    const { token } = req.body || {};
    if (!token || typeof token !== 'string') {
      return res.status(401).json({ valid: false, error: 'Token missing' });
    }

    const parts = token.split('.');
    if (parts.length !== 3) {
      return res.status(401).json({ valid: false, error: 'Malformed token' });
    }

    const [encodedHeader, encodedPayload, signature] = parts;
    const dataToVerify = `${encodedHeader}.${encodedPayload}`;

    const expectedSig = base64UrlEncode(
      crypto.createHmac('sha256', SECRET_KEY).update(dataToVerify).digest()
    );

    const sigBuf = Buffer.from(signature);
    const expectedBuf = Buffer.from(expectedSig);

    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return res.status(401).json({ valid: false, error: 'Invalid signature' });
    }

    const payload = JSON.parse(base64UrlDecode(encodedPayload));
    const now = Math.floor(Date.now() / 1000);

    if (payload.exp && payload.exp < now) {
      return res.status(401).json({ valid: false, error: 'Token expired' });
    }

    return res.status(200).json({
      valid: true,
      role: payload.role || 'user',
      exp: payload.exp
    });
  } catch (err) {
    return res.status(401).json({ valid: false, error: 'Verification failed' });
  }
};
