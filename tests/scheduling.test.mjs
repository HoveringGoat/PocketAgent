import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { startRelay, until } from './helpers.mjs';

async function heartbeatThreads(relay) {
  try {
    const state = JSON.parse(await readFile(relay.directory + '/fixture-history.json', 'utf8'));
    return Object.values(state).filter((thread) => thread.model === 'gpt-5.6-luna');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

test('usage heartbeat waits through a blackout and checks at its end off cadence', async () => {
  const localTime = (date) =>
    [date.getHours(), date.getMinutes(), date.getSeconds()]
      .map((value) => String(value).padStart(2, '0'))
      .join(':');
  const now = Date.now();
  const relay = await startRelay({
    extraEnv: {
      POCKETAGENT_FIXTURE_USAGE_UNUSED: '1',
      PocketAgent__EnableHeartbeats: 'true',
      PocketAgent__UsageWindowCheckIntervalSeconds: '86400',
      PocketAgent__UsageHeartbeatBlackoutEnabled: 'true',
      PocketAgent__UsageHeartbeatBlackoutStart: localTime(new Date(now - 60_000)),
      PocketAgent__UsageHeartbeatBlackoutEnd: localTime(new Date(now + 8_000)),
    },
  });
  try {
    await relay.pair();
    const usage = await (await relay.request('/usage')).json();
    assert.equal(usage.fiveHour.remainingPercent, 100);
    assert.deepEqual(await heartbeatThreads(relay), []);
    await until(
      async () => (await heartbeatThreads(relay)).some((thread) => thread.turns.length === 1),
      20_000,
    );
    assert.equal((await heartbeatThreads(relay)).length, 1);
  } finally {
    await relay.stop();
  }
});

test('starts an unused five-hour window with a hidden low-cost Luna ping once across restart', async () => {
  const extraEnv = {
    POCKETAGENT_FIXTURE_USAGE_UNUSED: '1',
    POCKETAGENT_FIXTURE_USAGE_RESET_AT: String(Math.floor(Date.now() / 1000) + 3600),
    PocketAgent__EnableHeartbeats: 'true',
    PocketAgent__UsageWindowCheckIntervalSeconds: '15',
  };
  let relay = await startRelay({ extraEnv });
  try {
    await relay.pair();
    await until(async () => (await heartbeatThreads(relay)).some((thread) =>
      thread.turns?.some((turn) => turn.items?.some((item) => item.content?.some((part) => part.text === 'ping'))),
    ), 25_000);
    const threads = await heartbeatThreads(relay);
    assert.equal(threads.length, 1);
    assert.equal(threads[0].turns.length, 1);
    assert.equal(threads[0].ephemeral, true);
    assert.equal(threads[0].reasoningEffort, 'low');
    assert.deepEqual(await (await relay.request('/conversations')).json(), []);

    const directory = relay.directory;
    await relay.stop();
    relay = await startRelay({ dataDirectory: directory, extraEnv });
    await relay.pair();
    // The fixture continues to report 100%, with the identical reset timestamp.
    // Allow the restarted worker's first 15-second tick to attempt its claim.
    await delay(17_000);
    assert.equal((await heartbeatThreads(relay)).length, 1);
    assert.equal((await heartbeatThreads(relay))[0].turns.length, 1);
  } finally {
    await relay.stop();
  }
});

test('an unused five-hour window does not trigger a ping when heartbeats are disabled', async () => {
  const relay = await startRelay({
    extraEnv: {
      POCKETAGENT_FIXTURE_USAGE_UNUSED: '1',
      PocketAgent__EnableHeartbeats: 'false',
      PocketAgent__UsageWindowCheckIntervalSeconds: '15',
    },
  });
  try {
    await relay.pair();
    const usage = await (await relay.request('/usage')).json();
    assert.equal(usage.fiveHour.remainingPercent, 100);
    await delay(17_000);
    assert.deepEqual(await heartbeatThreads(relay), []);
  } finally {
    await relay.stop();
  }
});

test('an unused five-hour window does not trigger a ping with only usage checks turned off', async () => {
  const relay = await startRelay({
    extraEnv: {
      POCKETAGENT_FIXTURE_USAGE_UNUSED: '1',
      PocketAgent__EnableHeartbeats: 'true',
      PocketAgent__UsageWindowCheckIntervalSeconds: '0',
    },
  });
  try {
    await relay.pair();
    const usage = await (await relay.request('/usage')).json();
    assert.equal(usage.fiveHour.remainingPercent, 100);
    await delay(17_000);
    assert.deepEqual(await heartbeatThreads(relay), []);
  } finally {
    await relay.stop();
  }
});

test('usage failure after work started never queues a replay of the original prompt', async () => {
  const relay = await startRelay();
  try {
    await relay.pair();
    const thread = await (await relay.request('/conversations', {})).json();
    await relay.request(`/conversations/${thread.id}/messages`, { text: 'quota-after-work' });
    await until(
      async () =>
        (await (await relay.request(`/conversations/${thread.id}`)).json()).status === 'failed',
    );
    assert.deepEqual(
      await (await relay.request(`/conversations/${thread.id}/scheduled`)).json(),
      [],
    );
  } finally {
    await relay.stop();
  }
});

test('usage deferral uses the latest exhausted window and never invents missing reset times', async () => {
  for (const unknown of [false, true]) {
    const relay = await startRelay({
      extraEnv: {
        POCKETAGENT_FIXTURE_EXHAUSTED: '1',
        ...(unknown
          ? { POCKETAGENT_FIXTURE_USAGE_WITHOUT_RESET: '1' }
          : { POCKETAGENT_FIXTURE_WEEKLY_EXHAUSTED: '1' }),
      },
    });
    try {
      await relay.pair();
      const usage = await (await relay.request('/usage')).json();
      assert.equal(JSON.stringify(usage).includes('private-account-id'), false);
      const thread = await (await relay.request('/conversations', {})).json();
      const receipt = await (
        await relay.request(`/conversations/${thread.id}/messages`, {
          text: 'After all windows reset',
        })
      ).json();
      assert.equal(receipt.queued, true);
      if (unknown) assert.equal(receipt.dueAt, null);
      else assert.ok(Date.parse(receipt.dueAt) > Date.now() + 23 * 60 * 60 * 1000);
    } finally {
      await relay.stop();
    }
  }
});

test('unavailable usage is explicit and does not disable ordinary conversation input', async () => {
  const relay = await startRelay({ extraEnv: { POCKETAGENT_FIXTURE_USAGE_UNSUPPORTED: '1' } });
  try {
    await relay.pair();
    const usage = await (await relay.request('/usage')).json();
    assert.equal(usage.available, false);
    assert.equal(usage.fiveHour, null);
    assert.equal(usage.weekly, null);
    assert.equal(usage.unavailableReason, 'Usage limits are unavailable.');
    const thread = await (await relay.request('/conversations', {})).json();
    const receipt = await (
      await relay.request(`/conversations/${thread.id}/messages`, { text: 'hold' })
    ).json();
    assert.equal(receipt.queued, false);
  } finally {
    await relay.stop();
  }
});

test('ChatGPT-only usage failures enter a quiet circuit until manually retried', async () => {
  const relay = await startRelay({ extraEnv: { POCKETAGENT_FIXTURE_USAGE_CHATGPT_ONLY: '1' } });
  try {
    await relay.pair();
    const first = await (await relay.request('/usage')).json();
    const second = await (await relay.request('/usage')).json();
    assert.equal(first.unavailableReason, 'Usage limits are unavailable for Platform API-key authentication.');
    assert.deepEqual(second, first);
    const retried = await (await relay.request('/usage/retry', {})).json();
    assert.equal(retried.available, false);
  } finally {
    await relay.stop();
  }
});

test('usage windows and durable scheduled messages dispatch once and can be canceled', async () => {
  let relay = await startRelay();
  try {
    assert.equal((await relay.request('/usage')).status, 401);
    await relay.pair();
    const usage = await (await relay.request('/usage')).json();
    assert.equal(usage.fiveHour.remainingPercent, 75);
    assert.equal(usage.weekly.remainingPercent, 40);
    const thread = await (await relay.request('/conversations', {})).json();
    const response = await relay.request(`/conversations/${thread.id}/scheduled`, {
      text: 'hold',
      dueAt: new Date(Date.now() + 3000).toISOString(),
    });
    assert.equal(response.status, 200);
    const queued = await response.json();
    const directory = relay.directory;
    await relay.stop();
    relay = await startRelay({ dataDirectory: directory });
    await relay.pair();
    await until(
      async () =>
        (await (await relay.request(`/conversations/${thread.id}/scheduled`)).json()).find(
          (job) => job.id === queued.id,
        )?.status === 'submitted',
    );
    const state = await (await relay.request(`/conversations/${thread.id}`)).json();
    assert.equal(state.items.filter((item) => item.type === 'userMessage').length, 1);
    assert.ok(state.items[0].timestamp);
    const next = await (
      await relay.request(`/conversations/${thread.id}/scheduled`, {
        text: 'never submit',
        dueAt: new Date(Date.now() + 60000).toISOString(),
      })
    ).json();
    assert.equal((await relay.request(`/scheduled/${next.id}/cancel`, {})).status, 204);
    assert.equal((await relay.request(`/scheduled/${queued.id}/cancel`, {})).status, 409);
  } finally {
    await relay.stop();
  }
});

test('exhausted usage queues until reset and revocation cancels pending work', async () => {
  let relay = await startRelay({ extraEnv: { POCKETAGENT_FIXTURE_EXHAUSTED: '1' } });
  try {
    await relay.pair();
    const thread = await (await relay.request('/conversations', {})).json();
    const sent = await relay.request(`/conversations/${thread.id}/messages`, {
      text: 'After reset',
    });
    assert.equal(sent.status, 202);
    const receipt = await sent.json();
    assert.equal(receipt.queued, true);
    assert.equal(
      (await (await relay.request(`/conversations/${thread.id}`)).json()).items.length,
      0,
    );
    const jobs = await (await relay.request(`/conversations/${thread.id}/scheduled`)).json();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].reason, 'usage-reset');
    await relay.request('/logout', {});
    const directory = relay.directory;
    await relay.stop();
    relay = await startRelay({ dataDirectory: directory });
    await relay.pair();
    const canceled = await (await relay.request(`/conversations/${thread.id}/scheduled`)).json();
    assert.equal(canceled[0].status, 'canceled');
  } finally {
    await relay.stop();
  }
});

test('scheduled delivery with a lost acknowledgement is never replayed after restart', async () => {
  let relay = await startRelay();
  try {
    await relay.pair();
    const thread = await (await relay.request('/conversations', {})).json();
    await relay.request(`/conversations/${thread.id}/scheduled`, {
      text: 'drop-before-ack',
      dueAt: new Date(Date.now() + 500).toISOString(),
    });
    await until(
      async () =>
        (await (await relay.request(`/conversations/${thread.id}/scheduled`)).json())[0]?.status ===
        'uncertain',
    );
    const directory = relay.directory;
    await relay.stop();
    relay = await startRelay({ dataDirectory: directory });
    await relay.pair();
    const job = (await (await relay.request(`/conversations/${thread.id}/scheduled`)).json())[0];
    assert.equal(job.status, 'uncertain');
    const state = await (await relay.request(`/conversations/${thread.id}`)).json();
    assert.equal(state.items.filter((item) => item.type === 'userMessage').length, 1);
  } finally {
    await relay.stop();
  }
});

test('a provider-reported usage failure after acceptance queues the unexecuted prompt once', async () => {
  const relay = await startRelay();
  try {
    await relay.pair();
    const thread = await (await relay.request('/conversations', {})).json();
    assert.equal(
      (await relay.request(`/conversations/${thread.id}/messages`, { text: 'quota-after-accept' }))
        .status,
      202,
    );
    const jobs = await until(async () => {
      const list = await (await relay.request(`/conversations/${thread.id}/scheduled`)).json();
      return list.length && list;
    });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].text, 'quota-after-accept');
    assert.equal(jobs[0].status, 'pending');
  } finally {
    await relay.stop();
  }
});
