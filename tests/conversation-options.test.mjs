import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, basename, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { spawn } from 'node:child_process';
import { startRelay, until, root, dotnet, freePort } from './helpers.mjs';

// Observe completion even when a fixture exits before its readiness message, and retain diagnostics.
function observeChild(child) {
  const observed = {
    child,
    stdout: '',
    stderr: '',
    closed: false,
    code: null,
    signal: null,
    error: null,
  };
  child.stdout.on('data', (chunk) => {
    observed.stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    observed.stderr += chunk.toString();
  });
  child.on('error', (error) => {
    observed.error = error;
  });
  child.on('close', (code, signal) => {
    observed.closed = true;
    observed.code = code;
    observed.signal = signal;
  });
  child.stdin.on('error', () => {}); // A fixture can close its input before cleanup.
  return observed;
}

function childDetails(observed) {
  return JSON.stringify({
    closed: observed.closed,
    code: observed.code,
    signal: observed.signal,
    error: observed.error?.message,
    stdout: observed.stdout.replace(/Pairing code: \d+/g, 'Pairing code: [redacted]'),
    stderr: observed.stderr.replace(/Pairing code: \d+/g, 'Pairing code: [redacted]'),
  });
}

async function waitForChild(observed, predicate, label) {
  try {
    await until(() => predicate() || observed.closed || observed.error, 30_000);
  } catch {
    assert.fail(label + ': ' + childDetails(observed));
  }
  assert.ok(predicate() && !observed.error, label + ': ' + childDetails(observed));
}

async function stopChild(observed, graceful = false) {
  if (!observed || observed.closed) return;
  if (graceful) {
    observed.child.stdin.end('\n');
    try {
      await until(() => observed.closed, 3000);
    } catch {
      /* Kill only our fixture if it did not exit. */
    }
  }
  if (!observed.closed) {
    observed.child.kill();
    await until(() => observed.closed, 3000);
  }
}

test(
  'a second host cannot migrate the database while another version owns the runtime',
  { skip: process.platform !== 'win32' },
  async () => {
    const directory = resolve(root, '.local', 'upgrade-lease-' + randomUUID());
    await mkdir(directory, { recursive: true });
    const database = new DatabaseSync(resolve(directory, 'pocketagent.db'));
    database.exec(
      'CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, repository TEXT NOT NULL)',
    );
    const serverDll =
      process.env.POCKETAGENT_TEST_SERVER_DLL ??
      resolve(root, 'src/PocketAgent.Server/bin/Release/net10.0/PocketAgent.Server.dll');
    // The release gate builds RelayChecks alongside the server. Use the same .NET runtime instead
    // of a shell process whose startup, quoting and redirected console behavior can vary on runners.
    const configuration = basename(dirname(dirname(serverDll)));
    const leaseDll =
      process.env.POCKETAGENT_TEST_LEASE_DLL ??
      resolve(
        root,
        'tests/PocketAgent.RelayChecks/bin',
        configuration,
        'net10.0/PocketAgent.RelayChecks.dll',
      );
    let owner;
    let challenger;
    try {
      owner = observeChild(
        spawn(dotnet, [leaseDll, '--hold-host-lease', directory], {
          cwd: root,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        }),
      );
      await waitForChild(
        owner,
        () => owner.stdout.split(/\r?\n/).includes('lease-ready'),
        'Lease fixture did not report readiness',
      );
      assert.equal(
        owner.closed,
        false,
        'Lease owner exited before challenger: ' + childDetails(owner),
      );
      challenger = observeChild(
        spawn(dotnet, [serverDll], {
          cwd: root,
          windowsHide: true,
          env: {
            ...process.env,
            PocketAgent__RepositoryPath: root,
            PocketAgent__DataDirectory: directory,
            PocketAgent__ListenAddress: '127.0.0.1',
            PocketAgent__Port: String(await freePort()),
            PocketAgent__EnableHeartbeats: 'false',
            PocketAgent__CodexExecutable: process.execPath,
            PocketAgent__CodexArguments__0: resolve(root, 'tests/fixtures/codex.mjs'),
            PocketAgent__CodexArguments__1: '',
            PocketAgent__CodexArguments__2: '',
            POCKETAGENT_FIXTURE_STATE: resolve(directory, 'fixture-history.json'),
          },
          stdio: ['pipe', 'pipe', 'pipe'],
        }),
      );
      await waitForChild(challenger, () => challenger.closed, 'Challenger did not exit');
      assert.ok(challenger.code !== null && challenger.code !== 0, childDetails(challenger));
      assert.match(
        challenger.stderr + challenger.stdout,
        /Another PocketAgent host is using this runtime directory/,
        'Challenger must fail specifically because the lease is held.',
      );
      assert.deepEqual(
        database
          .prepare('PRAGMA table_info(conversations)')
          .all()
          .map((column) => column.name),
        ['id', 'title', 'created_at', 'repository'],
        'A failed new host must not change an active older host’s database schema.',
      );
      assert.deepEqual(
        database
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
          .all()
          .map((row) => row.name),
        ['conversations'],
        'No new tables may be created before obtaining the host lease.',
      );
    } finally {
      try {
        await stopChild(challenger);
      } finally {
        try {
          await stopChild(owner, true);
        } finally {
          database.close();
        }
      }
    }
  },
);

test('external Codex threads stay out of the paired conversation list', async () => {
  const directory = resolve(root, '.local', `external-visibility-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const externalId = 'external-dot-thread';
  await writeFile(
    resolve(directory, 'fixture-history.json'),
    JSON.stringify({
      [externalId]: {
        id: externalId,
        name: 'Dot started task',
        cwd: root,
        model: 'gpt-6.1-sol',
        historyMode: 'legacy',
        status: { type: 'notLoaded' },
        turns: [],
      },
    }),
  );
  const relay = await startRelay({ dataDirectory: directory });
  try {
    await relay.pair();
    const response = await relay.request('/conversations');
    const conversations = await response.json();
    assert.equal(response.status, 200, conversations.error);
    assert.equal(
      conversations.some((conversation) => conversation.id === externalId),
      false,
    );
  } finally {
    await relay.stop();
  }
});

test('conversation folders and models remain independent across turns and restarts', async () => {
  const options = {
    PocketAgent__PermissionMode: 'ask',
    POCKETAGENT_EXPECT_PERMISSION_MODE: 'ask',
  };
  let relay = await startRelay({ extraEnv: options });
  try {
    assert.equal((await relay.request('/directories')).status, 401);
    assert.equal((await relay.request('/models')).status, 401);
    const paired = await relay.pairNative();
    const folder = resolve(relay.directory, 'Different workspace');
    await mkdir(folder);
    const listing = await (
      await relay.request(`/directories?path=${encodeURIComponent(relay.directory)}`)
    ).json();
    assert.ok(listing.directories.some((entry) => entry.path === folder));
    assert.equal((await relay.request('/directories?path=relative')).status, 400);
    assert.equal(
      (await relay.request(`/directories?path=${encodeURIComponent('\\\\host\\share')}`)).status,
      400,
    );
    assert.equal(
      (await relay.request('/conversations', { workingDirectory: resolve(folder, 'missing') }))
        .status,
      404,
    );
    assert.equal(
      (await relay.request('/conversations', { model: 'not-a-server-model' })).status,
      400,
    );
    const models = await (await relay.request('/models')).json();
    assert.equal(models.length, 2, 'Read every page of the server model catalog.');
    const first = await (
      await relay.request('/conversations', { workingDirectory: folder, model: models[0].model })
    ).json();
    const second = await (await relay.request('/conversations', {})).json();
    assert.equal(first.title, basename(folder));
    assert.equal(first.workingDirectory, folder);
    assert.equal(second.workingDirectory, root);
    assert.equal(second.model, 'gpt-6.1-sol');
    assert.equal(first.reasoningEffort, 'high');
    const path = `/conversations/${first.id}`;
    assert.equal(
      (
        await relay.request(`${path}/model-selection`, {
          model: models[1].model,
          effort: 'invalid',
        })
      ).status,
      400,
    );
    const unchanged = await (await relay.request(path)).json();
    assert.equal(unchanged.model, models[0].model);
    assert.equal(unchanged.reasoningEffort, 'high');
    await relay.request(`${path}/messages`, { text: 'hold' });
    const running = await until(async () => {
      const state = await (await relay.request(path)).json();
      return state.activeTurnId && state;
    });
    assert.equal((await relay.request(`${path}/model`, { model: models[1].model })).status, 409);
    assert.equal(
      (await relay.request(`${path}/model-selection`, { model: models[1].model, effort: 'low' }))
        .status,
      409,
    );
    assert.equal((await relay.request(`${path}/archive`, {})).status, 409);
    const text = 'Keep the conversation\u2019s folder \u2014 caf\u00e9 \u6f22\u5b57 \ud83d\ude00';
    await relay.request(`${path}/messages`, { text, expectedTurnId: running.activeTurnId });
    await until(async () =>
      (await (await relay.request(path)).json()).items.some((item) => item.text === text),
    );
    await relay.request(`${path}/interrupt`, {});
    await until(async () => (await (await relay.request(path)).json()).status === 'interrupted');
    const updated = await relay.request(`${path}/model-selection`, {
      model: models[1].model,
      effort: 'low',
    });
    assert.equal(updated.status, 200);
    const updatedSnapshot = await updated.json();
    assert.equal(updatedSnapshot.model, models[1].model);
    assert.equal(updatedSnapshot.reasoningEffort, 'low');
    const directory = relay.directory;
    await relay.stop();
    relay = await startRelay({
      dataDirectory: directory,
      extraEnv: { ...options, PocketAgent__RepositoryPath: directory },
    });
    relay.authenticateBearer(paired.token);
    assert.equal((await (await relay.request('/conversations')).json()).length, 2);
    assert.equal((await (await relay.request(path)).json()).reasoningEffort, 'low');
    assert.equal((await relay.request(`${path}/messages`, { text: 'hold' })).status, 202);
    const provider = JSON.parse(await readFile(resolve(directory, 'fixture-history.json'), 'utf8'));
    assert.equal(provider[first.id].cwd, folder);
    assert.equal(provider[first.id].model, models[1].model);
    assert.equal(provider[second.id].cwd, root);
    assert.equal((await (await relay.request(path)).json()).workingDirectory, folder);
  } finally {
    await relay.stop();
  }
});

test('empty new and reset conversations survive a server restart', async () => {
  const extraEnv = { POCKETAGENT_FIXTURE_DEFER_EMPTY_THREADS: '1' };
  let relay = await startRelay({ extraEnv });
  try {
    const paired = await relay.pairNative();
    const model = 'gpt-5.6-sol';
    const create = async (title) => {
      const response = await relay.request('/conversations', {
        title,
        model,
        reasoningEffort: 'low',
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const fresh = await create('Fresh after restart');
    const source = await create('Reset after restart');
    const reset = await relay.request(`/conversations/${source.id}/reset`, {});
    assert.equal(reset.status, 200);
    const replacement = await reset.json();
    assert.notEqual(replacement.id, source.id);
    const dataDirectory = relay.directory;
    await relay.stop();
    relay = await startRelay({ dataDirectory, extraEnv });
    relay.authenticateBearer(paired.token);
    for (const original of [fresh, replacement]) {
      const path = `/conversations/${original.id}`;
      const reopened = await relay.request(path);
      assert.equal(reopened.status, 200);
      const state = await reopened.json();
      assert.equal(state.status, 'idle');
      assert.equal(state.title, original.title);
      assert.equal(state.workingDirectory, original.workingDirectory);
      assert.equal(state.model, model);
      assert.equal(state.reasoningEffort, 'low');
      assert.deepEqual(state.items, []);
      assert.equal((await relay.request(`${path}/messages`, { text: 'hold' })).status, 202);
    }
  } finally {
    await relay.stop();
  }
});

test('archive hides idle conversations, cancels pending schedules and restores without replay', async () => {
  let relay = await startRelay();
  try {
    const paired = await relay.pairNative();
    const thread = await (await relay.request('/conversations', {})).json();
    const path = `/conversations/${thread.id}`;
    const dueAt = new Date(Date.now() + 3600000).toISOString();
    await relay.request(`${path}/scheduled`, { text: 'Future work', dueAt });
    const database = new DatabaseSync(resolve(relay.directory, 'pocketagent.db'));
    try {
      database
        .prepare("UPDATE scheduled_messages SET status='dispatching' WHERE conversation_id=?")
        .run(thread.id);
      assert.equal(
        (await relay.request(`${path}/archive`, {})).status,
        409,
        'Do not archive during an unacknowledged scheduled delivery.',
      );
      database
        .prepare("UPDATE scheduled_messages SET status='pending' WHERE conversation_id=?")
        .run(thread.id);
    } finally {
      database.close();
    }
    assert.equal((await relay.request(`${path}/archive`, {})).status, 200);
    assert.deepEqual(await (await relay.request('/conversations')).json(), []);
    assert.equal(
      (await (await relay.request('/conversations?archived=true')).json())[0].id,
      thread.id,
    );
    assert.equal((await (await relay.request(path)).json()).archived, true);
    assert.equal((await relay.request(`${path}/messages`, { text: 'hold' })).status, 409);
    assert.equal(
      (await relay.request(`${path}/scheduled`, { text: 'More work', dueAt })).status,
      409,
    );
    assert.equal((await relay.request(`${path}/model`, { model: 'gpt-6-astra' })).status, 409);
    assert.equal((await (await relay.request(`${path}/scheduled`)).json())[0].status, 'canceled');
    const directory = relay.directory;
    await relay.stop();
    relay = await startRelay({ dataDirectory: directory });
    relay.authenticateBearer(paired.token);
    assert.deepEqual(await (await relay.request('/conversations')).json(), []);
    assert.equal((await relay.request(`${path}/restore`, {})).status, 200);
    assert.equal((await (await relay.request('/conversations')).json())[0].id, thread.id);
    assert.equal((await (await relay.request(`${path}/scheduled`)).json())[0].status, 'canceled');
    assert.equal((await relay.request('/conversations/foreign/archive', {})).status, 404);
  } finally {
    await relay.stop();
  }
});

test('legacy database migration retains conversation folders and saved history', async () => {
  const directory = resolve(root, '.local', `legacy-conversations-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const id = randomUUID();
  const database = new DatabaseSync(resolve(directory, 'pocketagent.db'));
  database.exec(
    'CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL, repository TEXT NOT NULL)',
  );
  database
    .prepare('INSERT INTO conversations VALUES (?,?,?,?)')
    .run(id, 'Existing conversation', Math.floor(Date.now() / 1000), root);
  database.close();
  await writeFile(
    resolve(directory, 'fixture-history.json'),
    JSON.stringify({
      [id]: { id, cwd: root, historyMode: 'legacy', turns: [], status: { type: 'idle' } },
    }),
  );
  const relay = await startRelay({
    dataDirectory: directory,
    extraEnv: { PocketAgent__RepositoryPath: directory },
  });
  try {
    const paired = await relay.pairNative();
    const accessDatabase = new DatabaseSync(resolve(directory, 'pocketagent.db'));
    accessDatabase
      .prepare(
        'INSERT INTO conversation_access(conversation_id,device_id,granted_at) VALUES (?,?,?)',
      )
      .run(id, paired.deviceId, Math.floor(Date.now() / 1000));
    accessDatabase.close();
    const existing = await (await relay.request(`/conversations/${id}`)).json();
    assert.equal(existing.title, 'Existing conversation');
    assert.equal(existing.workingDirectory, root);
    assert.equal(existing.model, 'gpt-6.1-sol');
    assert.equal(existing.archived, false);
    assert.equal(
      (await relay.request(`/conversations/${id}/messages`, { text: 'hold' })).status,
      202,
    );
  } finally {
    await relay.stop();
  }
});

test('Unicode prompt and streamed response text survive provider and HTTP transport', async () => {
  const relay = await startRelay();
  try {
    await relay.pairNative();
    const thread = await (await relay.request('/conversations', {})).json();
    const path = `/conversations/${thread.id}`;
    const text = 'unicode: \u201cHello\u201d \u2014 caf\u00e9 \u6f22\u5b57 \ud83d\ude00';
    await relay.request(`${path}/messages`, { text });
    const completed = await until(async () => {
      const state = await (await relay.request(path)).json();
      return state.status === 'completed' && state;
    });
    assert.ok(completed.items.some((item) => item.type === 'userMessage' && item.text === text));
    assert.ok(
      completed.items.some(
        (item) =>
          item.type === 'agentMessage' &&
          item.text === 'It\u2019s ready \u2014 caf\u00e9 \u6f22\u5b57 \ud83d\ude00.',
      ),
    );
  } finally {
    await relay.stop();
  }
});

test('image references are exposed and can be retrieved from the conversation workspace', async () => {
  const relay = await startRelay();
  try {
    await relay.pairNative();
    const thread = await (await relay.request('/conversations', {})).json();
    const path = `/conversations/${thread.id}`;
    assert.equal((await relay.request(`${path}/messages`, { text: 'image' })).status, 202);
    const completed = await until(async () => {
      const state = await (await relay.request(path)).json();
      return state.status === 'completed' && state;
    });
    const image = completed.items.find((item) => item.images?.length)?.images[0];
    assert.ok(image, 'the rendered response should include an image reference');
    assert.equal(image.altText, 'fixture image');
    const response = await relay.request(`${path}/images?path=${encodeURIComponent(image.source)}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.ok((await response.arrayBuffer()).byteLength > 20);
    assert.equal(
      (await relay.request(`${path}/images?path=${encodeURIComponent('..\\outside.png')}`)).status,
      403,
    );
  } finally {
    await relay.stop();
  }
});
