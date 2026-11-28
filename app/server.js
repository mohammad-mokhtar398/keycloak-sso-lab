// ACME Demo Portal — a tiny web app protected by Keycloak with OpenID Connect.
// Authorization Code flow + PKCE, ID token signature checked against Keycloak's JWKS.
// No dependencies: Node 22 built-ins only, so every step of the protocol is visible.

const http = require('node:http');
const crypto = require('node:crypto');

const {
  PORT = 3180,
  PUBLIC_ISSUER,      // what the browser sees, and the "iss" in tokens
  INTERNAL_ISSUER,    // same realm, reached over the docker network
  CLIENT_ID,
  CLIENT_SECRET,
  APP_URL,
} = process.env;

const REDIRECT_URI = `${APP_URL}/callback`;
const sessions = new Map();   // sid -> { idToken, claims, created, seen }
const pending = new Map();    // state -> { verifier, nonce, created }

const SESSION_IDLE_MS = 30 * 60 * 1000;      // matches Keycloak SSO idle timeout
const SESSION_MAX_MS = 8 * 60 * 60 * 1000;
const LOGIN_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING = 1000;                    // cap unauthenticated state so /login can't exhaust memory
const SECURE_COOKIE = APP_URL.startsWith('https://') ? '; Secure' : '';

// Security headers on every response
const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cache-control': 'no-store',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

// Drop expired sessions and abandoned login attempts every minute
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of sessions) if (now - v.seen > SESSION_IDLE_MS || now - v.created > SESSION_MAX_MS) sessions.delete(k);
  for (const [k, v] of pending) if (now - v.created > LOGIN_TTL_MS) pending.delete(k);
}, 60 * 1000).unref();

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest();

function cookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').filter(Boolean)
    .map((c) => c.trim().split('=').map(decodeURIComponent)));
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---- JWKS + ID token verification -------------------------------------------------
let jwksCache = { at: 0, keys: [] };
async function signingKey(kid) {
  if (Date.now() - jwksCache.at > 10 * 60 * 1000 || !jwksCache.keys.find((k) => k.kid === kid)) {
    const res = await fetch(`${INTERNAL_ISSUER}/protocol/openid-connect/certs`);
    jwksCache = { at: Date.now(), keys: (await res.json()).keys };
  }
  const jwk = jwksCache.keys.find((k) => k.kid === kid);
  if (!jwk) throw new Error('Unknown signing key');
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

async function verifyIdToken(jwt, nonce) {
  const [h, p, s] = jwt.split('.');
  const header = JSON.parse(Buffer.from(h, 'base64url'));
  if (header.alg !== 'RS256') throw new Error(`Unexpected alg ${header.alg}`);
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), await signingKey(header.kid), Buffer.from(s, 'base64url'));
  if (!ok) throw new Error('Bad ID token signature');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  const now = Math.floor(Date.now() / 1000);
  if (claims.iss !== PUBLIC_ISSUER) throw new Error('Wrong issuer');
  if (![].concat(claims.aud).includes(CLIENT_ID)) throw new Error('Wrong audience');
  if (claims.exp < now - 30) throw new Error('ID token expired');
  if (claims.nonce !== nonce) throw new Error('Nonce mismatch');
  return claims;
}

// ---- Pages -----------------------------------------------------------------------
function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
:root{--bg:#f6f7fb;--card:#fff;--ink:#1d2433;--muted:#5b6475;--accent:#2f5bea;--line:#e3e6ee;--ok:#1a7f4b}
@media (prefers-color-scheme:dark){:root{--bg:#11141b;--card:#1a1f2a;--ink:#e8ebf2;--muted:#9aa3b5;--accent:#7b9bff;--line:#2a3140;--ok:#4fd18b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
main{max-width:760px;margin:48px auto;padding:0 16px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:28px}
h1{margin:0 0 6px;font-size:26px}p.muted{color:var(--muted);margin:0 0 20px}
a.btn{display:inline-block;background:var(--accent);color:#fff;text-decoration:none;padding:10px 18px;border-radius:9px;font-weight:600}
a.ghost{background:transparent;color:var(--accent);border:1px solid var(--line)}
table{width:100%;border-collapse:collapse;margin:18px 0}td{padding:8px 4px;border-bottom:1px solid var(--line);vertical-align:top}td:first-child{color:var(--muted);width:34%}
.tag{display:inline-block;padding:2px 10px;border-radius:99px;border:1px solid var(--line);margin:0 6px 4px 0;font-size:14px}
.ok{color:var(--ok);font-weight:600}pre{background:var(--bg);border:1px solid var(--line);border-radius:9px;padding:12px;overflow:auto;font-size:13px}
</style></head><body><main><div class="card">${body}</div></main></body></html>`;
}

function home(session) {
  if (!session) {
    return page('ACME Demo Portal', `<h1>ACME Demo Portal</h1>
<p class="muted">This app has no passwords of its own. Sign-in is handled by Keycloak, which checks users against the company LDAP directory.</p>
<a class="btn" href="/login">Sign in with ACME SSO</a>`);
  }
  const c = session.claims;
  const roles = (c.roles || []).filter((r) => !r.startsWith('default-roles') && !['offline_access', 'uma_authorization'].includes(r));
  const mfa = (c.amr || []).includes('otp') || c.acr === '2';
  return page('ACME Demo Portal', `<h1>Welcome, ${esc(c.given_name || c.preferred_username)}</h1>
<p class="muted"><span class="ok">✔ Signed in with single sign-on</span> — this app never saw your password.</p>
<table>
<tr><td>Username</td><td>${esc(c.preferred_username)}</td></tr>
<tr><td>Name</td><td>${esc(c.name || '')}</td></tr>
<tr><td>Email</td><td>${esc(c.email || '')}</td></tr>
<tr><td>Roles (from LDAP groups)</td><td>${roles.map((r) => `<span class="tag">${esc(r)}</span>`).join('') || '—'}</td></tr>
<tr><td>Second factor used</td><td>${mfa ? '<span class="ok">Yes (OTP)</span>' : 'No'}</td></tr>
<tr><td>Token issuer</td><td>${esc(c.iss)}</td></tr>
</table>
${roles.includes('finance') ? '<p>💰 <b>Finance area:</b> visible only to the finance role.</p>' : ''}
${roles.includes('it-admins') ? '<p>🛠️ <b>Admin tools:</b> visible only to IT admins (MFA enforced).</p>' : ''}
<details><summary>Verified ID token claims</summary><pre>${esc(JSON.stringify(c, null, 2))}</pre></details>
<p style="margin-top:20px"><a class="btn ghost" href="/logout">Sign out everywhere</a></p>`);
}

// ---- Routes ----------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, APP_URL);
  for (const [h, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(h, v);
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { allow: 'GET' }); return res.end(); }

  const sid = cookies(req).sid;
  let session = sid && sessions.get(sid);
  if (session) {
    const now = Date.now();
    if (now - session.seen > SESSION_IDLE_MS || now - session.created > SESSION_MAX_MS) { sessions.delete(sid); session = null; }
    else session.seen = now;
  }

  try {
    if (url.pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(home(session));
    }

    if (url.pathname === '/login') {
      const state = b64url(crypto.randomBytes(16));
      const nonce = b64url(crypto.randomBytes(16));
      const verifier = b64url(crypto.randomBytes(32));
      if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value);
      pending.set(state, { verifier, nonce, created: Date.now() });
      const auth = new URL(`${PUBLIC_ISSUER}/protocol/openid-connect/auth`);
      auth.search = new URLSearchParams({
        client_id: CLIENT_ID, response_type: 'code', scope: 'openid profile email',
        redirect_uri: REDIRECT_URI, state, nonce,
        code_challenge: b64url(sha256(verifier)), code_challenge_method: 'S256',
      });
      res.writeHead(302, { location: auth.toString() });
      return res.end();
    }

    if (url.pathname === '/callback') {
      const state = url.searchParams.get('state');
      const p = pending.get(state);
      pending.delete(state);
      if (!p || Date.now() - p.created > LOGIN_TTL_MS) throw new Error('Unknown or expired login attempt');
      if (url.searchParams.get('error')) throw new Error(url.searchParams.get('error_description') || url.searchParams.get('error'));

      // Back-channel: exchange the code for tokens (client secret + PKCE verifier)
      const tokenRes = await fetch(`${INTERNAL_ISSUER}/protocol/openid-connect/token`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          authorization: 'Basic ' + Buffer.from(`${encodeURIComponent(CLIENT_ID)}:${encodeURIComponent(CLIENT_SECRET)}`).toString('base64'),
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code', code: url.searchParams.get('code'),
          redirect_uri: REDIRECT_URI, code_verifier: p.verifier,
        }),
      });
      const tokens = await tokenRes.json();
      if (!tokenRes.ok) throw new Error(tokens.error_description || 'Token exchange failed');

      const claims = await verifyIdToken(tokens.id_token, p.nonce);
      const newSid = b64url(crypto.randomBytes(24));
      if (sid) sessions.delete(sid);   // never reuse a pre-login session id (session fixation)
      sessions.set(newSid, { idToken: tokens.id_token, claims, created: Date.now(), seen: Date.now() });
      res.writeHead(302, { location: '/', 'set-cookie': `sid=${newSid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_MS / 1000}${SECURE_COOKIE}` });
      return res.end();
    }

    if (url.pathname === '/logout') {
      if (sid) sessions.delete(sid);
      const end = new URL(`${PUBLIC_ISSUER}/protocol/openid-connect/logout`);
      end.search = new URLSearchParams({
        client_id: CLIENT_ID, post_logout_redirect_uri: `${APP_URL}/`,
        ...(session ? { id_token_hint: session.idToken } : {}),
      });
      res.writeHead(302, { location: end.toString(), 'set-cookie': `sid=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${SECURE_COOKIE}` });
      return res.end();
    }

    if (url.pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }

    res.writeHead(404); res.end('Not found');
  } catch (err) {
    // Log the detail server-side; show the user a generic message
    console.error('[auth]', err.message);
    res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page('Sign-in error', `<h1>Sign-in failed</h1><p class="muted">The sign-in could not be completed. Please try again.</p><a class="btn" href="/">Back</a>`));
  }
});

server.listen(PORT, () => console.log(`Demo portal on ${APP_URL}`));
