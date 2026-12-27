'use strict';
// Sign-in state for the app. Tokens stay in the main process: status() is all a window ever sees.
const fs = require('node:fs');
const path = require('node:path');
const oauth = require('./oauth');
const { createTokenStore } = require('./token-store');

const EXPIRY_MARGIN_MS = 60 * 1000;

// Client ID from the environment, or from the JSON downloaded from Google Cloud ("Desktop app").
function loadConfig(dir, env = process.env) {
  if (env.SHIELD_GOOGLE_CLIENT_ID) {
    return { clientId: env.SHIELD_GOOGLE_CLIENT_ID.trim(), clientSecret: (env.SHIELD_GOOGLE_CLIENT_SECRET || '').trim() };
  }
  try {
    const json = JSON.parse(fs.readFileSync(path.join(dir, 'google-oauth.json'), 'utf8'));
    const c = json.installed || json;
    if (typeof c.client_id === 'string' && c.client_id) {
      return { clientId: c.client_id.trim(), clientSecret: String(c.client_secret || '').trim() };
    }
  } catch { /* not set up */ }
  return null;
}

function createGoogleAuth({ dir, safeStorage, fetch, openExternal, platform, env, timeoutMs }) {
  const tokens = createTokenStore({ dir, safeStorage, platform });
  const config = () => loadConfig(dir, env);
  let session = null;      // { clientId, profile, accessToken, expiresAt, refreshToken }
  let loading = null;
  let pending = null;      // AbortController of the sign-in in progress
  let refreshing = null;
  let persisted = false;
  let generation = 0;      // bumped on sign-in and sign-out; late results are dropped
  let writes = Promise.resolve();

  // Disk changes run one at a time, so a slow save cannot bring back a signed-out session.
  const queue = job => (writes = writes.then(job, job));
  const persist = (value, mine) => queue(async () => {
    if (mine !== generation) return;
    try { persisted = await tokens.save(value); } catch { persisted = false; }
    if (mine !== generation) tokens.remove();
  });

  const ensureLoaded = () => (loading ||= (async () => {
    const mine = generation;
    const saved = await tokens.load();
    if (mine === generation && saved?.refreshToken !== undefined && saved.clientId === config()?.clientId) {
      session = saved;
      persisted = true;
    }
  })());

  async function status() {
    await ensureLoaded();
    return {
      configured: !!config(),
      configFile: path.join(dir, 'google-oauth.json'),
      pending: !!pending,
      signedIn: !!session,
      email: session?.profile.email || '',
      name: session?.profile.name || '',
      persisted: !!session && persisted
    };
  }

  async function signIn() {
    const client = config();
    if (!client) throw new oauth.OAuthError('not_configured', 'No Google client ID is set up yet.');
    if (pending) throw new oauth.OAuthError('busy', 'A sign-in is already in progress.');
    const controller = pending = new AbortController();
    try {
      await ensureLoaded();
      const result = await oauth.signIn({ ...client, fetch, openExternal, signal: controller.signal, timeoutMs });
      if (controller.signal.aborted) throw new oauth.OAuthError('cancelled', 'Sign-in was cancelled.');
      session = { clientId: client.clientId, ...result };
      persisted = false;
      await persist(session, ++generation);
    } finally {
      if (pending === controller) pending = null;
    }
    return status();
  }

  const cancel = () => { pending?.abort(); };

  async function signOut() {
    cancel();
    await ensureLoaded();
    const old = session;
    session = null;
    persisted = false;
    generation++;
    await queue(() => tokens.remove());
    let revoked = true;
    const token = old?.refreshToken || old?.accessToken;
    if (token) revoked = await oauth.revoke({ token, fetch }).then(() => true, () => false);
    return { ...(await status()), revoked };
  }

  // For main-process code that calls Google APIs. Never expose the result over IPC.
  async function getAccessToken() {
    await ensureLoaded();
    if (!session) return null;
    if (session.expiresAt - EXPIRY_MARGIN_MS > Date.now()) return session.accessToken;
    if (!session.refreshToken) return null;
    const client = config();
    if (!client || client.clientId !== session.clientId) return null;
    const mine = generation;
    if (refreshing?.generation !== mine) {
      const promise = (async () => {
        try {
          const next = await oauth.refresh({ ...client, refreshToken: session.refreshToken, fetch });
          if (mine !== generation) return null;
          session = { ...session, ...next, refreshToken: next.refreshToken || session.refreshToken };
          await persist(session, mine);
          return mine === generation ? next.accessToken : null;
        } catch (error) {
          if (error.code !== 'invalid_grant') throw error;
          if (mine === generation) { // revoked or expired: signed out
            session = null;
            generation++;
            await queue(() => tokens.remove());
          }
          return null;
        }
      })();
      const entry = refreshing = { generation: mine, promise };
      promise.catch(() => {}).then(() => { if (refreshing === entry) refreshing = null; });
    }
    return refreshing.promise;
  }

  return { status, signIn, cancel, signOut, getAccessToken };
}

module.exports = { createGoogleAuth, loadConfig };
