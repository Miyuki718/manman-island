const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { mkdtemp, readdir, realpath, rm } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');

test('only the two owners can write, and only explicitly shared notes reach guests', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'island-test-'));
  const reservation = createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const root = join(__dirname, '..');

  let running;
  let errors = '';
  function start(publicOrigin = '') {
    errors = '';
    running = spawn(process.execPath, [join(root, 'server.mjs')], {
      cwd: root,
      env: {
        ...process.env,
        ROOM_PORT: String(port),
        ROOM_DB_PATH: join(folder, 'room.sqlite'),
        ROOM_PUBLIC_ORIGIN: publicOrigin,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    running.stderr.on('data', chunk => { errors += chunk.toString(); });
  }

  async function stop() {
    if (running && running.exitCode === null && running.signalCode === null) {
      const stopped = new Promise(resolve => running.once('exit', resolve));
      running.kill();
      await stopped;
    }
  }

  async function waitForServer() {
    for (let attempt = 0; attempt < 80; attempt += 1) {
      if (running.exitCode !== null) break;
      if ((await fetch(origin + '/api/session').catch(() => null))?.ok) return;
      await delay(40);
    }
    assert.fail('Preview server did not become ready. ' + errors);
  }

  async function request(path, { method = 'GET', body, cookie, extra, status } = {}) {
    const headers = {
      ...(method !== 'GET' && { Origin: origin, 'Content-Type': 'application/json', 'X-Room-Request': '1' }),
      ...(cookie && { Cookie: cookie }),
      ...extra,
    };
    const response = await fetch(origin + path, {
      method, headers, redirect: 'manual', body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (status !== undefined) assert.equal(response.status, status, path);
    return response;
  }

  const passwordOne = 'fixture island first 37';
  const passwordTwo = 'fixture island second 49';
  async function login(username, password) {
    const response = await request('/api/login', { method: 'POST', body: { username, password }, status: 200 });
    const session = response.headers.get('set-cookie');
    assert.match(session, /httponly/i);
    return session.split(';')[0];
  }

  t.after(async () => {
    await stop();
    const cleanupTarget = await realpath(folder);
    assert.equal(dirname(cleanupTarget), await realpath(tmpdir()));
    await rm(cleanupTarget, { recursive: true, force: true });
  });

  const publicOrigin = 'https://room.example.test';
  await t.test('production refuses to start on a fresh database', async () => {
    start(publicOrigin);
    try {
      const closed = await Promise.race([once(running, 'close'), delay(4000, null, { ref: false })]);
      assert.ok(closed, 'Uninitialized server should exit during startup.');
      assert.notEqual(closed[0], 0);
      assert.match(errors, /Initialize both accounts locally before enabling ROOM_PUBLIC_ORIGIN/);
    } finally {
      await stop();
    }
  });

  start();
  await waitForServer();

  assert.equal((await (await request('/api/session')).json()).setupRequired, true);
  const setup = { nameOne: '测试岛主甲', passwordOne, nameTwo: '测试岛主乙', passwordTwo };
  assert.equal((await request('/api/setup', { method: 'POST', body: setup })).ok, true);
  assert.equal((await (await request('/api/session')).json()).setupRequired, false);
  assert.equal((await request('/api/setup', { method: 'POST', body: setup })).ok, false);
  await request('/api/messages', { status: 401 });
  await request('/api/messages', { method: 'POST', body: { text: '游客写入' }, status: 401 });
  await request('/play/home.css', { status: 200 });
  const guestGame = await request('/play/games/cat-2048/', { extra: { Accept: 'text/html' } });
  assert.equal(guestGame.status, 200);

  const one = await login('one', passwordOne);
  const two = await login('two', passwordTwo);
  const privateText = '<b>仅两人可以看的测试</b>';
  const publicText = '访客可见的测试';
  const privateResult = await request('/api/messages', { method: 'POST', body: { text: privateText }, cookie: one });
  assert.equal(privateResult.ok, true);
  const privateNote = (await privateResult.json()).message;
  assert.equal(privateNote.visibility, 'private');
  assert.equal((await request('/api/messages', { method: 'POST', body: { text: publicText, visibility: 'public' }, cookie: two })).ok, true);
  assert.equal((await request('/api/messages', {
    method: 'POST', body: { text: '其他站点写入' }, cookie: one, extra: { Origin: 'https://not-this-room.example' },
  })).status, 403);

  const publicFeed = (await (await request('/api/guest/messages', { status: 200 })).json()).messages;
  assert.deepEqual(publicFeed.map(note => note.text), [publicText]);
  const completeFeed = (await (await request('/api/messages', { cookie: two, status: 200 })).json()).messages;
  assert.deepEqual(completeFeed.map(note => note.text), [privateText, publicText]);
  assert.equal((await request('/api/messages/' + privateNote.id, { method: 'DELETE', cookie: two })).ok, false);
  assert.equal((await request('/api/messages/' + privateNote.id, { method: 'DELETE', cookie: one })).ok, true);

  const games = await readdir(join(root, 'play', 'games'));
  assert.equal(games.length, 14);
  await Promise.all(games.map(game => request('/play/games/' + game + '/', { status: 200 })));
  assert.equal((await request('/api/logout', { method: 'POST', cookie: two })).ok, true);
  await request('/api/messages', { cookie: two, status: 401 });

  await stop();
  start();
  await waitForServer();
  const signedInAgain = await login('one', passwordOne);
  const persisted = (await (await request('/api/messages', { cookie: signedInAgain, status: 200 })).json()).messages;
  assert.deepEqual(persisted.map(note => note.text), [publicText]);

  await t.test('initialized room works behind HTTPS and preserves guest privacy', async () => {
    await stop();
    start(publicOrigin);
    await waitForServer();

    // Send the headers the HTTPS reverse proxy would forward; the upstream is local HTTP.
    const proxyHeaders = { Host: new URL(publicOrigin).host, Origin: publicOrigin };
    const session = await request('/api/session', { extra: proxyHeaders, status: 200 });
    assert.deepEqual(await session.json(), { setupRequired: false, user: null });
    assert.equal(session.headers.get('cache-control'), 'no-store');
    await request('/api/setup', { method: 'POST', body: setup, extra: proxyHeaders, status: 404 });
    await request('/api/login', {
      method: 'POST', body: { username: 'one', password: passwordOne }, status: 403,
    });

    const signedIn = await request('/api/login', {
      method: 'POST', body: { username: 'one', password: passwordOne }, extra: proxyHeaders, status: 200,
    });
    const cookie = signedIn.headers.get('set-cookie');
    assert.match(cookie, /^__Host-little_island_room=/);
    for (const flag of [/; Path=\/(?:;|$)/i, /; Secure(?:;|$)/i, /; HttpOnly(?:;|$)/i, /; SameSite=Strict(?:;|$)/i]) {
      assert.match(cookie, flag);
    }
    assert.doesNotMatch(cookie, /; Domain=/i);
    const ownerCookie = cookie.split(';')[0];

    await request('/api/messages', {
      method: 'POST', body: { text: '跨站留言' }, cookie: ownerCookie,
      extra: { ...proxyHeaders, Origin: 'https://other.example.test' }, status: 403,
    });
    await request('/api/messages', {
      method: 'POST', body: { text: '访客留言' }, extra: proxyHeaders, status: 401,
    });
    const productionPrivateText = '上线后只给两位岛主看的留言';
    const posted = await request('/api/messages', {
      method: 'POST', body: { text: productionPrivateText }, cookie: ownerCookie, extra: proxyHeaders, status: 201,
    });
    assert.equal((await posted.json()).message.visibility, 'private');

    await request('/api/messages', { extra: proxyHeaders, status: 401 });
    const guest = await request('/api/guest/messages', { extra: proxyHeaders, status: 200 });
    assert.equal(guest.headers.get('cache-control'), 'no-store');
    const guestNotes = (await guest.json()).messages;
    assert.deepEqual(guestNotes.map(note => note.text), [publicText]);
    assert.equal(Object.hasOwn(guestNotes[0], 'author'), false);
    const inbox = await request('/api/messages', { cookie: ownerCookie, extra: proxyHeaders, status: 200 });
    assert.deepEqual((await inbox.json()).messages.map(note => note.text), [publicText, productionPrivateText]);
  });
});