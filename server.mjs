import { makeDuels } from './duels.mjs';
import { createArena } from './arena.mjs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const deriveKey = promisify(scrypt);
const project = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.ROOM_PORT ?? 8793);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('ROOM_PORT must be a port number from 1 to 65535.');
}

const originSetting = process.env.ROOM_PUBLIC_ORIGIN;
const publicOrigin = originSetting ? new URL(originSetting) : null;
if (publicOrigin && (publicOrigin.protocol !== 'https:' || publicOrigin.origin !== originSetting)) {
  throw new Error('ROOM_PUBLIC_ORIGIN must be an HTTPS origin without a path or trailing slash.');
}

const localHosts = new Set(['127.0.0.1:' + port, 'localhost:' + port]);
const cookieName = publicOrigin ? '__Host-little_island_room' : 'little_island_room';
const sessionAge = 7 * 24 * 60 * 60;
const maxBodyBytes = 8192;
const maxMessageCharacters = 500;
const loginWindowMs = 60_000;
const maxLoginAttempts = 8;
const loginAttempts = [];
const ids = new Set(['one', 'two']);
const cookieTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const dummySalt = randomBytes(16).toString('hex');
const dummyHash = Buffer.alloc(64);

function isWithin(base, target) {
  const child = relative(base, target);
  return child === '' || (child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child));
}

const publicDir = resolve(project, 'public');
const playDir = resolve(project, 'play');
mkdirSync(publicDir, { recursive: true });
mkdirSync(playDir, { recursive: true });
const publicRoot = realpathSync(publicDir);
const playRoot = realpathSync(playDir);
if (isWithin(publicRoot, playRoot) || isWithin(playRoot, publicRoot)) {
  throw new Error('The public and play directories must be separate.');
}

const requestedDb = resolve(project, process.env.ROOM_DB_PATH || 'data/room.sqlite');
const databaseParent = dirname(requestedDb);
if ([publicDir, playDir, publicRoot, playRoot].some(root => isWithin(root, requestedDb))) {
  throw new Error('ROOM_DB_PATH must be outside both web directories.');
}
mkdirSync(databaseParent, { recursive: true, mode: 0o700 });
const databasePath = resolve(realpathSync(databaseParent), relative(databaseParent, requestedDb));
if ([publicRoot, playRoot].some(root => isWithin(root, databasePath))) {
  throw new Error('ROOM_DB_PATH must be outside both web directories.');
}
if (existsSync(databasePath)) {
  if (!lstatSync(databasePath).isFile()) throw new Error('ROOM_DB_PATH must be a regular file.');
} else {
  closeSync(openSync(databasePath, 'wx', 0o600));
}

const db = new DatabaseSync(databasePath);
db.exec(
  "PRAGMA foreign_keys = ON;" +
  "PRAGMA busy_timeout = 5000;" +
  "CREATE TABLE IF NOT EXISTS accounts (" +
  "  id TEXT PRIMARY KEY CHECK (id IN ('one', 'two'))," +
  "  name TEXT NOT NULL, salt TEXT NOT NULL, password_hash TEXT NOT NULL" +
  ");" +
  "CREATE TABLE IF NOT EXISTS sessions (" +
  "  token_hash TEXT PRIMARY KEY," +
  "  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE," +
  "  expires_at INTEGER NOT NULL" +
  ");" +
  "CREATE TABLE IF NOT EXISTS messages (" +
  "  id INTEGER PRIMARY KEY AUTOINCREMENT," +
  "  account_id TEXT NOT NULL REFERENCES accounts(id)," +
  "  text TEXT NOT NULL, created_at TEXT NOT NULL," +
  "  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public'))" +
  ");"
);

// Older room databases had one private message stream. Preserve that privacy on migration.
db.exec('BEGIN IMMEDIATE');
try {
  const columns = db.prepare('PRAGMA table_info(messages)').all();
  if (!columns.some(column => column.name === 'visibility')) {
    db.exec(
      "ALTER TABLE messages ADD COLUMN visibility TEXT NOT NULL DEFAULT 'private' " +
      "CHECK (visibility IN ('private', 'public'))"
    );
  }
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

const statements = {
  accountCount: db.prepare('SELECT count(*) AS count FROM accounts'),
  account: db.prepare('SELECT id, name, salt, password_hash FROM accounts WHERE id = ?'),
  addAccount: db.prepare('INSERT INTO accounts (id, name, salt, password_hash) VALUES (?, ?, ?, ?)'),
  session: db.prepare(
    'SELECT a.id, a.name FROM sessions s JOIN accounts a ON a.id = s.account_id ' +
    'WHERE s.token_hash = ? AND s.expires_at > ?'
  ),
  addSession: db.prepare('INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)'),
  delSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  pruneSessions: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
  messages: db.prepare(
    'SELECT m.id, m.account_id AS author, a.name, m.text, m.created_at AS createdAt, m.visibility ' +
    'FROM messages m JOIN accounts a ON a.id = m.account_id ORDER BY m.id DESC LIMIT 100'
  ),
  guestMessages: db.prepare(
    'SELECT m.id, a.name, m.text, m.created_at AS createdAt, m.visibility ' +
    "FROM messages m JOIN accounts a ON a.id = m.account_id WHERE m.visibility = 'public' " +
    'ORDER BY m.id DESC LIMIT 100'
  ),
  addMessage: db.prepare(
    'INSERT INTO messages (account_id, text, created_at, visibility) VALUES (?, ?, ?, ?)'
  ),
  delMessage: db.prepare('DELETE FROM messages WHERE id = ? AND account_id = ?'),
};

const count = statements.accountCount.get().count;
if (count !== 0 && count !== 2) {
  throw new Error('The room database must contain either zero or two accounts.');
}
if (publicOrigin && count !== 2) {
  throw new Error('Initialize both accounts locally before enabling ROOM_PUBLIC_ORIGIN.');
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function headers(response, contentType) {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', contentType);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('X-Robots-Tag', 'noindex, nofollow');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (publicOrigin) response.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

function json(response, status, body) {
  headers(response, 'application/json; charset=utf-8');
  response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  response.writeHead(status);
  response.end(JSON.stringify(body));
}

function tokenHash(value) {
  return createHash('sha256').update(value).digest('hex');
}

function requestToken(request) {
  for (const part of (request.headers.cookie || '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === cookieName && cookieTokenPattern.test(value || '')) return value;
  }
  return null;
}

function requestUser(request) {
  const token = requestToken(request);
  return token ? statements.session.get(tokenHash(token), Date.now()) ?? null : null;
}

function setCookie(response, token, age) {
  const flags = '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + age;
  response.setHeader('Set-Cookie', cookieName + '=' + token + flags + (publicOrigin ? '; Secure' : ''));
}

function revoke(request) {
  const token = requestToken(request);
  if (token) statements.delSession.run(tokenHash(token));
}

function validateHost(request) {
  const host = request.headers.host;
  if (typeof host !== 'string' || (!localHosts.has(host) && host !== publicOrigin?.host)) {
    throw new RequestError(400, '请求地址无效。');
  }
}

function validateWrite(request) {
  const allowedOrigin = publicOrigin?.origin || 'http://' + request.headers.host;
  if (request.headers.origin !== allowedOrigin ||
      (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin')) {
    throw new RequestError(403, '请在双人房间页面内操作。');
  }
}

async function readJson(request) {
  const type = (request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json' ||
      (request.headers['content-encoding'] && request.headers['content-encoding'] !== 'identity')) {
    throw new RequestError(415, '请使用 JSON 格式。');
  }
  if (Number(request.headers['content-length']) > maxBodyBytes) {
    throw new RequestError(413, '请求内容太长。');
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) throw new RequestError(413, '请求内容太长。');
    chunks.push(chunk);
  }

  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new RequestError(400, '无法读取请求内容。');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new RequestError(400, '请求内容无效。');
  }
  return body;
}

function nameValue(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  const length = [...name].length;
  if (length < 1 || length > 24 || /[\p{Cc}\u2028\u2029]/u.test(name)) {
    throw new RequestError(400, '名字须为 1 至 24 个字符。');
  }
  return name;
}

function passwordValue(value) {
  if (typeof value !== 'string' || [...value].length < 12 || Buffer.byteLength(value) > 256 ||
      !/\S/u.test(value)) {
    throw new RequestError(400, '密码至少 12 个字符，且不能全是空白。');
  }
  return value;
}

async function passwordRecord(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await deriveKey(password, Buffer.from(salt, 'hex'), 64);
  return { salt, hash: hash.toString('hex') };
}

let setupRunning = false;

async function setup(request) {
  if (publicOrigin) throw new RequestError(404, '没有这个地址。');
  if (statements.accountCount.get().count !== 0 || setupRunning) {
    throw new RequestError(409, '双人房间已设置或正在设置。');
  }
  const body = await readJson(request);
  const names = [nameValue(body.nameOne), nameValue(body.nameTwo)];
  const passwords = [passwordValue(body.passwordOne), passwordValue(body.passwordTwo)];
  if (passwords[0] === passwords[1]) throw new RequestError(400, '请为两位成员设置不同的密码。');
  if (statements.accountCount.get().count !== 0 || setupRunning) {
    throw new RequestError(409, '双人房间已设置或正在设置。');
  }
  setupRunning = true;
  try {
    const records = await Promise.all(passwords.map(passwordRecord));
    db.exec('BEGIN IMMEDIATE');
    try {
      if (statements.accountCount.get().count !== 0) {
        throw new RequestError(409, '双人房间已设置。');
      }
      statements.addAccount.run('one', names[0], records[0].salt, records[0].hash);
      statements.addAccount.run('two', names[1], records[1].salt, records[1].hash);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    console.info('[room] initialized two accounts');
  } finally {
    setupRunning = false;
  }
}

async function login(request, response) {
  const body = await readJson(request);
  const now = Date.now();
  while (loginAttempts.length && loginAttempts[0] <= now - loginWindowMs) loginAttempts.shift();
  if (loginAttempts.length >= maxLoginAttempts) {
    const retry = Math.ceil((loginAttempts[0] + loginWindowMs - now) / 1000);
    response.setHeader('Retry-After', retry);
    throw new RequestError(429, '尝试次数过多，请稍后再试。');
  }
  loginAttempts.push(now);

  const username = body.username;
  const password = body.password;
  if (!ids.has(username) || typeof password !== 'string' || Buffer.byteLength(password) > 256) {
    throw new RequestError(401, '账号或密码不正确。');
  }

  const account = statements.account.get(username);
  const salt = Buffer.from(account?.salt || dummySalt, 'hex');
  const expected = account ? Buffer.from(account.password_hash, 'hex') : dummyHash;
  const actual = await deriveKey(password, salt, expected.length);
  if (!timingSafeEqual(actual, expected) || !account) {
    throw new RequestError(401, '账号或密码不正确。');
  }

  revoke(request);
  statements.pruneSessions.run(Date.now());
  const token = randomBytes(32).toString('base64url');
  statements.addSession.run(tokenHash(token), account.id, Date.now() + sessionAge * 1000);
  setCookie(response, token, sessionAge);
  return { id: account.id, name: account.name };
}

function needUser(request) {
  const user = requestUser(request);
  if (!user) throw new RequestError(401, '请先登录双人房间。');
  return user;
}

const duel = makeDuels(db, RequestError);
const arena = createArena(db, RequestError);

async function handleApi(request, response, pathname) {
  const method = request.method;
  if (method !== 'GET') validateWrite(request);

  if (pathname.startsWith('/api/duels/') && ['GET','POST'].includes(method)) {
    const user = needUser(request);
    const body = method === 'POST' ? await readJson(request) : null;
    return json(response, 200, duel(pathname.slice(11), user, body));
  }
  if (pathname === '/api/connect4' && ['GET', 'POST'].includes(method)) {
    const user = needUser(request);
    const input = method === 'POST' ? await readJson(request) : null;
    return json(response, 200, arena(user, input));
  }

  if (method === 'GET' && pathname === '/api/session') {
    return json(response, 200, {
      setupRequired: !publicOrigin && statements.accountCount.get().count === 0,
      user: requestUser(request),
    });
  }

  if (method === 'GET' && pathname === '/api/guest/messages') {
    return json(response, 200, { messages: statements.guestMessages.all().reverse() });
  }

  if (method === 'POST' && pathname === '/api/setup') {
    await setup(request);
    return json(response, 201, { user: null });
  }
  if (method === 'POST' && pathname === '/api/login') {
    return json(response, 200, { user: await login(request, response) });
  }
  if (method === 'POST' && pathname === '/api/logout') {
    revoke(request);
    setCookie(response, '', 0);
    return json(response, 200, { user: null });
  }

  if (/^\/api\/messages(?:\/[1-9][0-9]*)?$/.test(pathname)) {
    const user = needUser(request);
    if (method === 'GET' && pathname === '/api/messages') {
      return json(response, 200, { messages: statements.messages.all().reverse() });
    }
    if (method === 'POST' && pathname === '/api/messages') {
      const body = await readJson(request);
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || [...text].length > maxMessageCharacters || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
        throw new RequestError(400, '留言须为 1 至 500 个字符。');
      }
      const visibility = body.visibility === undefined ? 'private' : body.visibility;
      if (visibility !== 'private' && visibility !== 'public') {
        throw new RequestError(400, '留言可见范围无效。');
      }
      const createdAt = new Date().toISOString();
      const { lastInsertRowid: id } = statements.addMessage.run(user.id, text, createdAt, visibility);
      return json(response, 201, {
        message: { id, author: user.id, name: user.name, text, createdAt, visibility },
      });
    }

    if (method === 'DELETE' && pathname !== '/api/messages') {
      const id = Number(pathname.slice('/api/messages/'.length));
      if (!Number.isSafeInteger(id) || statements.delMessage.run(id, user.id).changes !== 1) {
        throw new RequestError(404, '没有找到可删除的留言。');
      }
      return json(response, 200, { deleted: true });
    }
  }
  throw new RequestError(404, '没有这个地址。');
}

const mimeTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.gif', 'image/gif'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.jpeg', 'image/jpeg'],
  ['.jpg', 'image/jpeg'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mp3', 'audio/mpeg'],
  ['.mp4', 'video/mp4'],
  ['.ogg', 'audio/ogg'],
  ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json'],
  ['.webp', 'image/webp'],
  ['.woff2', 'font/woff2'],
]);

function targetPath(request) {
  const raw = (request.url || '').split('?')[0];
  let path;
  try {
    path = decodeURIComponent(raw);
  } catch {
    throw new RequestError(400, '请求地址无效。');
  }
  if (!path.startsWith('/') || path.startsWith('//') ||
      path.slice(1).replace(/\/$/, '').split('/').some(segment =>
        segment && (!/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(segment) || segment.endsWith('.'))) ||
      path.includes('//') || /[\\\u0000-\u001f\u007f]/.test(path)) {
    throw new RequestError(400, '请求地址无效。');
  }
  return path;
}

function redirect(response, location) {
  headers(response, 'text/plain; charset=utf-8');
  response.writeHead(303, { Location: location });
  response.end();
}

async function serveStatic(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    throw new RequestError(405, '不支持这个请求方法。');
  }

  const playPath = /^\/play(?:\/|$)/i.test(pathname);

  if (playPath && pathname === '/play') return redirect(response, '/play/');
  const root = playPath ? playRoot : publicRoot;
  const requested = resolve(root, '.' + (playPath ? pathname.slice(5) : pathname));
  let file;
  let contentType;
  try {
    let actual = await realpath(requested);
    if (!isWithin(root, actual) || (!playPath && isWithin(playRoot, actual)) ||
        actual === databasePath) {
      throw new RequestError(404, '没有这个地址。');
    }
    if ((await stat(actual)).isDirectory()) {
      actual = await realpath(resolve(actual, 'index.html'));
      if (!pathname.endsWith('/')) return redirect(response, pathname + '/');
    }
    if (!isWithin(root, actual) || (!playPath && isWithin(playRoot, actual)) ||
        actual === databasePath || !(await stat(actual)).isFile()) {
      throw new RequestError(404, '没有这个地址。');
    }
    contentType = mimeTypes.get(extname(actual).toLowerCase());
    if (!contentType) throw new RequestError(404, '没有这个地址。');
    file = await readFile(actual);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      throw new RequestError(404, '没有这个地址。');
    }
    throw error;
  }

  headers(response, contentType);
  const gamePage = playPath && pathname.startsWith('/play/games/');
  if (gamePage) response.setHeader('X-Frame-Options','SAMEORIGIN');
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'" +
      (playPath ? " 'unsafe-inline'" : '') +
      "; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; " +
      "base-uri 'none'; form-action 'self'; frame-ancestors " + (gamePage ? "'self'" : "'none'") + "; worker-src 'none'"
  );
  response.writeHead(200, { 'Content-Length': file.length });
  response.end(request.method === 'HEAD' ? undefined : file);
}

const server = createServer(
  { requestTimeout: 12_000, headersTimeout: 8000, keepAliveTimeout: 5000, maxHeaderSize: 8192 },
  async (request, response) => {
    try {
      validateHost(request);
      const pathname = targetPath(request);
      if (pathname === '/api' || pathname.startsWith('/api/')) {
        await handleApi(request, response, pathname);
      } else {
        await serveStatic(request, response, pathname);
      }
    } catch (error) {
      if (response.headersSent || response.destroyed) return;
      if (error instanceof RequestError) {
        if (!request.complete) response.setHeader('Connection', 'close');
        json(response, error.status, { error: error.message });
      } else {
        console.error('[room] request failed:', error.code || error.name);
        json(response, 500, { error: '房间暂时无法处理请求，请稍后重试。' });
      }
    }
  }
);

server.on('error', error => {
  console.error('[room] could not start:', error.code || error.name);
  db.close();
  process.exitCode = 1;
});

server.listen(port, '127.0.0.1', () => {
  console.info('[room] listening on http://127.0.0.1:' + port + (publicOrigin ? ' behind HTTPS proxy' : ''));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.close(() => db.close()));
}
