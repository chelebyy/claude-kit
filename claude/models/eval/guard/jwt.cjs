'use strict';
// OpenShell'in uzantı servislerine gönderdiği kısa ömürlü belirteci doğrular (yukarı akış belgesi: "Authenticating
// Extensions", v0.1.10). Yalnızca Node'un kendi crypto modülünü kullanır.
//
// Sınananlar: başlıkta typ = openshell-ext+jwt ve alg = EdDSA (algoritma belirteçten okunmaz, sabittir); imza
// (Ed25519, ağ geçidinin açık anahtarıyla); süre; tam eşleşen aud; iss = openshell-gateway:<gateway_id>;
// caller_kind izinli türlerden biri; supervisor çağrısında sandbox_id dolu. Belirteç süresi dolana kadar yeniden
// kullanılır, bu yüzden yinelenen jti reddedilmez.
const crypto = require('node:crypto');

const MAX_TOKEN_BYTES = 8192;
const TYP = 'openshell-ext+jwt';

function part(s) {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) throw new Error('malformed token');
  return Buffer.from(s, 'base64url');
}

// publicKeyPem: ağ geçidinin imzalama anahtarının AÇIK yarısı. Özel anahtar bu servise hiçbir zaman verilmez.
function verifier({ publicKeyPem, gatewayId, audience, kid, now = () => Date.now() }) {
  const key = crypto.createPublicKey(publicKeyPem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the gateway public key must be an Ed25519 key');
  if (!gatewayId || !audience) throw new Error('gateway id and audience are required');
  const issuer = 'openshell-gateway:' + gatewayId;
  // Dönen: claims nesnesi. Geçersiz belirteçte Error fırlatır; ileti belirteçten metin taşımaz.
  return function verify(token, allowedKinds) {
    if (typeof token !== 'string' || !token || token.length > MAX_TOKEN_BYTES) throw new Error('missing token');
    const seg = token.split('.');
    if (seg.length !== 3) throw new Error('malformed token');
    let header;
    let claims;
    try { header = JSON.parse(part(seg[0]).toString('utf8')); claims = JSON.parse(part(seg[1]).toString('utf8')); } catch { throw new Error('malformed token'); }
    if (!header || header.typ !== TYP || header.alg !== 'EdDSA') throw new Error('wrong token type');
    if (kid && header.kid !== kid) throw new Error('unknown signing key');
    if (!crypto.verify(null, Buffer.from(seg[0] + '.' + seg[1]), key, part(seg[2]))) throw new Error('bad signature');
    if (!claims || typeof claims !== 'object' || Array.isArray(claims)) throw new Error('malformed token');
    const t = Math.floor(now() / 1000);
    if (!Number.isFinite(claims.exp) || claims.exp <= t) throw new Error('token expired');
    if (claims.nbf !== undefined && !(Number.isFinite(claims.nbf) && claims.nbf <= t + 60)) throw new Error('token not yet valid');
    if (claims.aud !== audience) throw new Error('wrong audience');
    if (claims.iss !== issuer) throw new Error('wrong issuer');
    if (!allowedKinds.includes(claims.caller_kind)) throw new Error('caller kind not accepted');
    if (claims.caller_kind === 'supervisor' && (typeof claims.sandbox_id !== 'string' || !claims.sandbox_id)) throw new Error('supervisor token without a sandbox id');
    return claims;
  };
}

// "authorization: Bearer <belirteç>" başlığından belirteci alır.
function bearer(value) {
  const m = /^Bearer ([A-Za-z0-9._-]+)$/.exec(String(value || ''));
  return m ? m[1] : '';
}

module.exports = { verifier, bearer, TYP };
