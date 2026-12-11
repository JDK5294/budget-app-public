const enc = new TextEncoder();
const b64u = (bytes) => {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const unb64u = (s) => {
  const b = String(s).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b + "=".repeat((4 - b.length % 4) % 4)), (c) => c.charCodeAt(0));
};
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
class AuthError extends Error {
}
const fail = (msg) => {
  throw new AuthError(msg);
};
function cbor(bytes, pos = 0) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  function item() {
    if (pos >= bytes.length) fail("Bad passkey data.");
    const first = bytes[pos++];
    const major = first >> 5;
    const info = first & 31;
    let n = info;
    if (info === 24) n = bytes[pos++];
    else if (info === 25) {
      n = view.getUint16(pos);
      pos += 2;
    } else if (info === 26) {
      n = view.getUint32(pos);
      pos += 4;
    } else if (info === 27) {
      n = Number(view.getBigUint64(pos));
      pos += 8;
    } else if (info > 27) fail("Bad passkey data.");
    switch (major) {
      case 0:
        return n;
      case 1:
        return -1 - n;
      case 2: {
        const out = bytes.slice(pos, pos + n);
        pos += n;
        return out;
      }
      case 3: {
        const out = new TextDecoder().decode(bytes.slice(pos, pos + n));
        pos += n;
        return out;
      }
      case 4: {
        const out = [];
        for (let i = 0; i < n; i++) out.push(item());
        return out;
      }
      case 5: {
        const out = new Map();
        for (let i = 0; i < n; i++) {
          const k = item();
          out.set(k, item());
        }
        return out;
      }
      case 7:
        return info === 20 ? false : info === 21 ? true : null;
      default:
        return fail("Bad passkey data.");
    }
  }
  const value = item();
  return { value, end: pos };
}
function coseToKey(cose) {
  const kty = cose.get(1);
  const alg = cose.get(3);
  if (kty === 2 && alg === -7 && cose.get(-1) === 1) {
    return { alg, jwk: { kty: "EC", crv: "P-256", x: b64u(cose.get(-2)), y: b64u(cose.get(-3)), ext: true } };
  }
  if (kty === 3 && alg === -257) {
    return { alg, jwk: { kty: "RSA", n: b64u(cose.get(-1)), e: b64u(cose.get(-2)), alg: "RS256", ext: true } };
  }
  return fail("This kind of passkey isn\u2019t supported.");
}
const importKey = (alg, jwk) => alg === -7 ? crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]) : crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
function parseAuthData(ad) {
  if (ad.length < 37) fail("Bad passkey data.");
  const out = { rpIdHash: ad.slice(0, 32), flags: ad[32], signCount: new DataView(ad.buffer, ad.byteOffset + 33, 4).getUint32(0) };
  if (out.flags & 64) {
    const len = new DataView(ad.buffer, ad.byteOffset + 53, 2).getUint16(0);
    out.credId = ad.slice(55, 55 + len);
    out.cose = cbor(ad, 55 + len).value;
  }
  return out;
}
async function checkClient(clientDataB64, type, expect) {
  const raw = unb64u(clientDataB64);
  let c;
  try {
    c = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    fail("Bad passkey data.");
  }
  if (c.type !== type) fail("Bad passkey data.");
  if (c.challenge !== expect.challenge) fail("That sign-in request expired. Try again.");
  if (c.origin !== expect.origin) fail("That passkey belongs to a different site.");
  return raw;
}
async function checkAuthData(ad, rpId, { register } = {}) {
  if (!equal(ad.rpIdHash, await sha256(enc.encode(rpId)))) fail("That passkey belongs to a different site.");
  if (!(ad.flags & 1)) fail("The passkey wasn\u2019t confirmed.");
  if (!(ad.flags & 4)) fail("Face ID, Touch ID or your screen lock is needed.");
  if (register && !(ad.flags & 64)) fail("Bad passkey data.");
}
async function verifyRegistration(cred, { challenge, origin, rpId }) {
  await checkClient(cred?.response?.clientDataJSON, "webauthn.create", { challenge, origin });
  const att = cbor(unb64u(cred.response.attestationObject)).value;
  if (!(att instanceof Map) || !(att.get("authData") instanceof Uint8Array)) fail("Bad passkey data.");
  const ad = parseAuthData(att.get("authData"));
  await checkAuthData(ad, rpId, { register: true });
  if (b64u(ad.credId) !== cred.rawId) fail("Bad passkey data.");
  const { alg, jwk } = coseToKey(ad.cose);
  await importKey(alg, jwk);
  return { id: cred.rawId, jwk, alg, signCount: ad.signCount };
}
function derToRaw(der) {
  if (der[0] !== 48) fail("Bad passkey signature.");
  let p = 2;
  const out = new Uint8Array(64);
  for (let i = 0; i < 2; i++) {
    if (der[p++] !== 2) fail("Bad passkey signature.");
    let len = der[p++];
    let start = p;
    while (len > 32 && der[start] === 0) {
      start++;
      len--;
    }
    if (len > 32) fail("Bad passkey signature.");
    out.set(der.slice(start, start + len), i * 32 + (32 - len));
    p = start + len;
  }
  return out;
}
async function verifyAssertion(cred, stored, { challenge, origin, rpId }) {
  const clientRaw = await checkClient(cred?.response?.clientDataJSON, "webauthn.get", { challenge, origin });
  const adRaw = unb64u(cred.response.authenticatorData);
  const ad = parseAuthData(adRaw);
  await checkAuthData(ad, rpId);
  const signed = new Uint8Array([...adRaw, ...await sha256(clientRaw)]);
  const sig = unb64u(cred.response.signature);
  const key = await importKey(stored.alg, stored.jwk);
  const ok = stored.alg === -7 ? await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(sig), signed) : await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, signed);
  if (!ok) fail("That passkey didn\u2019t check out.");
  if ((ad.signCount || stored.signCount) && ad.signCount <= stored.signCount) fail("That passkey didn\u2019t check out.");
  return ad.signCount;
}
const randomToken = (n = 32) => b64u(crypto.getRandomValues(new Uint8Array(n)));
const hashToken = async (t) => [...await sha256(enc.encode(t))].map((b) => b.toString(16).padStart(2, "0")).join("");
export {
  AuthError,
  b64u,
  cbor,
  hashToken,
  randomToken,
  unb64u,
  verifyAssertion,
  verifyRegistration
};
