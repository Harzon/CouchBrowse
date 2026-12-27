'use strict';
// Google OAuth 2.0 for installed apps: system browser + PKCE (S256) + loopback redirect.
// No Electron imports: fetch and openExternal are passed in.
const http = require('node:http');
const crypto = require('node:crypto');

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const SCOPES = ['openid', 'email', 'profile'];
const CALLBACK_PATH = '/callback';
const SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30 * 1000;

class OAuthError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'OAuthError';
    this.code = code;
  }
}

const randomUrlSafe = bytes => crypto.randomBytes(bytes).toString('base64url');
const challengeFor = verifier => crypto.createHash('sha256').update(verifier, 'ascii').digest('base64url');

function createPkce() {
  const verifier = randomUrlSafe(64); // 86 characters (RFC 7636 allows 43-128)
  return { verifier, challenge: challengeFor(verifier) };
}

function sameSecret(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const page = text => `<!doctype html><meta charset="utf-8"><title>CouchBrowse</title>` +
  `<body style="font:16px system-ui;text-align:center;margin-top:20vh"><p>${text}</p>`;

// One-shot callback server bound to 127.0.0.1 on a random port. Requests that do not carry the
// expected state are refused and ignored, so another local program cannot end or hijack the flow.
async function startLoopback({ state, timeoutMs = SIGN_IN_TIMEOUT_MS, signal }) {
  let settle, done = false, host = '';
  const result = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  result.catch(() => {}); // the caller awaits it later

  const server = http.createServer((req, res) => {
    const reply = (status, text) => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", Connection: 'close'
      });
      res.end(page(text)); // never echoes anything from the request
    };
    // The Host check stops DNS-rebinding pages from talking to this server.
    if (req.method !== 'GET' || req.headers.host !== host) return reply(400, 'Bad request.');
    let url;
    try { url = new URL(req.url, `http://${host}`); } catch { return reply(400, 'Bad request.'); }
    if (url.pathname !== CALLBACK_PATH) return reply(404, 'Not found.');
    if (done) return reply(409, 'This sign-in has already finished.');
    if (!sameSecret(url.searchParams.get('state') ?? '', state)) return reply(400, 'Sign-in state does not match.');

    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    if (!error && !code) return reply(400, 'Missing authorization code.');
    done = true;
    reply(200, error ? 'Sign-in was not completed. You can close this tab.'
      : 'Return to CouchBrowse to finish signing in. You can close this tab.');
    res.on('close', () => finish(error
      ? new OAuthError(error === 'access_denied' ? 'access_denied' : 'authorization_failed',
        error === 'access_denied' ? 'Sign-in was cancelled in the browser.' : 'Google refused the sign-in request.')
      : null, code));
  });

  const abort = () => finish(new OAuthError('cancelled', 'Sign-in was cancelled.'));
  const timer = setTimeout(() => finish(new OAuthError('timeout', 'Sign-in timed out.')), timeoutMs);

  function finish(error, code) {
    done = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    server.close();
    server.closeAllConnections();
    if (error) settle.reject(error); else settle.resolve(code);
  }

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  host = `127.0.0.1:${server.address().port}`;
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });

  return { redirectUri: `http://${host}${CALLBACK_PATH}`, result, close: abort };
}

async function postForm(fetchFn, url, params, signal) {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      credentials: 'omit',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout
    });
  } catch {
    if (signal?.aborted) throw new OAuthError('cancelled', 'Sign-in was cancelled.');
    throw new OAuthError('network', 'Could not reach Google. Check your connection.');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Google's error fields describe the problem and contain no secrets.
    const code = String(body.error || 'http_' + response.status);
    const detail = body.error_description ? `: ${String(body.error_description).slice(0, 200)}` : '';
    throw new OAuthError(code, `Google returned ${code}${detail}`);
  }
  return body;
}

// The ID token comes straight from Google's token endpoint over TLS, which OpenID Connect
// (core 3.1.3.7) accepts in place of checking the signature. Its claims are still checked.
// Do not use this function for a token received from anywhere else.
function readIdToken(idToken, { clientId, nonce, now = Date.now() }) {
  let claims;
  try { claims = JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString('utf8')); } catch { claims = null; }
  const valid = claims &&
    ['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) &&
    claims.aud === clientId && claims.exp * 1000 > now && typeof claims.sub === 'string' &&
    claims.nonce === nonce;
  if (!valid) throw new OAuthError('invalid_id_token', 'Google returned an identity token that failed validation.');
  const text = v => (typeof v === 'string' ? v : '');
  return { sub: claims.sub, email: text(claims.email), name: text(claims.name) };
}

function tokensFrom(body, now) {
  if (typeof body.access_token !== 'string' || !body.access_token) {
    throw new OAuthError('invalid_response', 'Google did not return an access token.');
  }
  return {
    accessToken: body.access_token,
    expiresAt: now + (Number(body.expires_in) || 0) * 1000,
    refreshToken: typeof body.refresh_token === 'string' ? body.refresh_token : ''
  };
}

const secretParam = clientSecret => (clientSecret ? { client_secret: clientSecret } : {});

async function signIn({ clientId, clientSecret, fetch, openExternal, signal, timeoutMs, scopes = SCOPES }) {
  const { verifier, challenge } = createPkce();
  const state = randomUrlSafe(32);
  const nonce = randomUrlSafe(32);
  const loopback = await startLoopback({ state, signal, timeoutMs });
  try {
    const url = new URL(AUTH_ENDPOINT);
    url.search = new URLSearchParams({
      client_id: clientId, redirect_uri: loopback.redirectUri, response_type: 'code', scope: scopes.join(' '),
      state, nonce, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account'
    }).toString();
    if (signal?.aborted) throw new OAuthError('cancelled', 'Sign-in was cancelled.');
    try { await openExternal(url.href); } catch { throw new OAuthError('browser', 'Could not open your system browser.'); }
    const code = await loopback.result;
    const body = await postForm(fetch, TOKEN_ENDPOINT, {
      client_id: clientId, ...secretParam(clientSecret), code, code_verifier: verifier,
      grant_type: 'authorization_code', redirect_uri: loopback.redirectUri
    }, signal);
    const now = Date.now();
    return { ...tokensFrom(body, now), profile: readIdToken(body.id_token, { clientId, nonce, now }) };
  } finally {
    loopback.close(); // does nothing harmful if it already finished
  }
}

async function refresh({ clientId, clientSecret, refreshToken, fetch }) {
  const body = await postForm(fetch, TOKEN_ENDPOINT, {
    client_id: clientId, ...secretParam(clientSecret), refresh_token: refreshToken, grant_type: 'refresh_token'
  });
  return tokensFrom(body, Date.now());
}

const revoke = ({ token, fetch }) => postForm(fetch, REVOKE_ENDPOINT, { token });

module.exports = { OAuthError, createPkce, challengeFor, startLoopback, readIdToken, signIn, refresh, revoke, SCOPES };
