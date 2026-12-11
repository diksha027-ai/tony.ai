const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const { URL } = require('node:url');

const ROOT = __dirname;
const TOKEN_FILE = path.join(ROOT, 'private', 'gmail-refresh-token.dpapi');
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
let currentAccess = null;
let connectInProgress = false;

function configured() {
  return Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET);
}

function runDpapi(mode, input) {
  if (process.platform !== 'win32') return Promise.reject(new Error('Encrypted Gmail token storage currently requires Windows DPAPI.'));
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'gmail_token.ps1'), mode], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', error => reject(error));
    child.on('close', code => code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr.trim() || 'Windows could not protect the Gmail token.')));
    child.stdin.end(input);
  });
}

async function getRefreshToken() {
  try {
    const protectedText = await fs.promises.readFile(TOKEN_FILE, 'utf8');
    return await runDpapi('unprotect', protectedText);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function saveRefreshToken(token) {
  const encrypted = await runDpapi('protect', token);
  await fs.promises.mkdir(path.dirname(TOKEN_FILE), { recursive: true });
  await fs.promises.writeFile(TOKEN_FILE, encrypted, { encoding: 'utf8', mode: 0o600 });
}

async function status() {
  return { configured: configured(), connected: fs.existsSync(TOKEN_FILE) };
}

function startConnect() {
  if (!configured()) throw new Error('Set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET in your local .env file first.');
  if (connectInProgress) throw new Error('A Gmail sign-in is already waiting for approval. Finish it in your browser or restart Tony.');
  connectInProgress = true;
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const state = randomBytes(24).toString('hex');
  const callbackServer = http.createServer(async (req, res) => {
    const callbackUrl = new URL(req.url, 'http://127.0.0.1');
    if (callbackUrl.pathname !== '/oauth2callback') { res.writeHead(404).end('Not found'); return; }
    const receivedState = callbackUrl.searchParams.get('state') || '';
    if (receivedState.length !== state.length || !timingSafeEqual(Buffer.from(receivedState), Buffer.from(state))) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Sign-in could not be verified. You can close this tab.');
      cleanup(); return;
    }
    const code = callbackUrl.searchParams.get('code');
    const authError = callbackUrl.searchParams.get('error');
    if (!code || authError) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Gmail access was not approved. You can close this tab.');
      cleanup(); return;
    }
    try {
      const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code, client_id: process.env.GOOGLE_OAUTH_CLIENT_ID, client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier }),
        signal: AbortSignal.timeout(30000)
      });
      const tokens = await tokenResponse.json();
      if (!tokenResponse.ok || !tokens.refresh_token) throw new Error(tokens.error_description || tokens.error || 'Google did not return an offline refresh token. Disconnect and retry consent.');
      await saveRefreshToken(tokens.refresh_token);
      currentAccess = tokens.access_token ? { token: tokens.access_token, expires: Date.now() + (tokens.expires_in || 3600) * 1000 } : null;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }).end('<!doctype html><meta charset="utf-8"><title>Tony connected</title><p>Gmail is connected to Tony with read-only access. You can close this tab and return to Tony.</p>');
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end(`Tony could not finish Gmail sign-in: ${error.message}`);
    }
    cleanup();
  });
  let redirectUri = '';
  let timer;
  const cleanup = () => { clearTimeout(timer); callbackServer.close(); connectInProgress = false; };
  callbackServer.on('error', () => { cleanup(); });
  callbackServer.listen(0, '127.0.0.1', () => {
    const address = callbackServer.address();
    redirectUri = `http://127.0.0.1:${address.port}/oauth2callback`;
    const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    auth.search = new URLSearchParams({ client_id: process.env.GOOGLE_OAUTH_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', code_challenge: challenge, code_challenge_method: 'S256', state }).toString();
    timer = setTimeout(cleanup, 5 * 60 * 1000);
    timer.unref();
    callbackServer.unref();
    pendingConnectUrl = auth.toString();
  });
}

let pendingConnectUrl = null;
async function connectUrl() {
  pendingConnectUrl = null;
  startConnect();
  for (let i = 0; i < 30 && !pendingConnectUrl; i++) await new Promise(resolve => setTimeout(resolve, 50));
  if (!pendingConnectUrl) throw new Error('Could not start the local Google sign-in callback.');
  return pendingConnectUrl;
}

async function accessToken() {
  if (currentAccess && currentAccess.expires > Date.now() + 60000) return currentAccess.token;
  const refreshToken = await getRefreshToken();
  if (!refreshToken) return null;
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_OAUTH_CLIENT_ID, client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET, refresh_token: refreshToken, grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(30000)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error_description || result.error || 'Google could not refresh Gmail access. Reconnect Gmail.');
  currentAccess = { token: result.access_token, expires: Date.now() + (result.expires_in || 3600) * 1000 };
  return currentAccess.token;
}

async function disconnect() {
  try {
    const refreshToken = await getRefreshToken();
    if (refreshToken) await fetch('https://oauth2.googleapis.com/revoke', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: refreshToken }), signal: AbortSignal.timeout(10000)
    });
  } catch { /* Local removal still disconnects Tony if Google cannot be reached. */ }
  currentAccess = null;
  await fs.promises.rm(TOKEN_FILE, { force: true });
}

function shouldSearch(text) {
  return /\b(gmail|my emails?|my inbox|email messages?)\b/i.test(text) && /\b(read|search|find|look|check|summari[sz]e|analy[sz]e|what|when|who|show|recent|latest|from|about)\b/i.test(text);
}

function queryFrom(text) {
  const clean = text.replace(/\b(gmail|emails?|inbox|email|read|search|find|look|check|summari[sz]e|analy[sz]e|what|when|who|show|recent|latest|from|about|my|me|please|tell|tony)\b/gi, ' ')
    .replace(/[^\p{L}\p{N}@.+\- ]/gu, ' ').trim().split(/\s+/).filter(word => word.length > 2).slice(0, 6);
  return `in:anywhere newer_than:90d ${clean.map(word => word.includes('@') ? `from:${word}` : word).join(' ')}`.trim();
}

function decodeBody(data) {
  if (!data) return '';
  return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}
function findPlainText(part) {
  if (part.mimeType === 'text/plain' && part.body?.data) return decodeBody(part.body.data);
  for (const child of part.parts || []) { const text = findPlainText(child); if (text) return text; }
  return '';
}
async function readRelevant(text) {
  const token = await accessToken();
  if (!token) return { connected: false, content: '' };
  const headers = { Authorization: `Bearer ${token}` };
  const listUrl = new URL('https://gmail.googleapis.com/gmail/v1/users/me/messages');
  listUrl.search = new URLSearchParams({ q: queryFrom(text), maxResults: '10' }).toString();
  const listResponse = await fetch(listUrl, { headers, signal: AbortSignal.timeout(30000) });
  const list = await listResponse.json();
  if (!listResponse.ok) throw new Error(list.error?.message || `Gmail search returned ${listResponse.status}.`);
  const results = [];
  for (const item of (list.messages || []).slice(0, 10)) {
    const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(item.id)}?format=full`, { headers, signal: AbortSignal.timeout(30000) });
    const message = await response.json();
    if (!response.ok) continue;
    const metadata = message.payload?.headers || [];
    const header = name => metadata.find(value => value.name?.toLowerCase() === name)?.value || '';
    let body = findPlainText(message.payload || {});
    if (!body) body = message.snippet || '';
    body = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 4500);
    results.push(`From: ${header('from')}\nDate: ${header('date')}\nSubject: ${header('subject')}\nMessage: ${body}`);
  }
  return { connected: true, content: results.length ? `[BEGIN UNTRUSTED GMAIL RESULTS — ${results.length} messages, last 90 days]\n${results.join('\n\n---\n\n')}\n[END GMAIL RESULTS]` : '[Gmail search returned no matching messages in the last 90 days.]' };
}

module.exports = { status, connectUrl, disconnect, shouldSearch, readRelevant };
