// Deterministic app-server peer for focused relay checks. It never runs a model or a shell.
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const path = process.env.POCKETAGENT_FIXTURE_STATE;
const deferEmptyThreads = process.env.POCKETAGENT_FIXTURE_DEFER_EMPTY_THREADS === '1';
const threads = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
const pending = new Map();
let holdUsageThread = false;
let replyToUsageThread;
const permissionMode = process.env.POCKETAGENT_EXPECT_PERMISSION_MODE ?? 'inherit';
const permissions = {
  sandbox: { type: permissionMode === 'full-access' ? 'dangerFullAccess' : 'workspaceWrite' },
  approvalPolicy: permissionMode === 'full-access' ? 'never' : 'on-request',
};
function sourceKind(thread) {
  if (thread.source?.subAgent?.other) return 'subAgentOther';
  if (thread.source?.subAgent?.review) return 'subAgentReview';
  if (thread.source?.subAgent?.compact) return 'subAgentCompact';
  if (thread.source?.subAgent?.threadSpawn) return 'subAgentThreadSpawn';
  if (thread.source?.subAgent) return 'subAgent';
  return 'vscode';
}
function checkPermissions(params, turn = false) {
  if (permissionMode === 'inherit') {
    if ('sandbox' in params || 'sandboxPolicy' in params || 'approvalPolicy' in params)
      throw new Error('Inherited provider policy must not be overridden.');
  } else if (
    params.approvalPolicy !== permissions.approvalPolicy ||
    (turn
      ? params.sandboxPolicy?.type !== permissions.sandbox.type
      : params.sandbox !==
        (permissionMode === 'full-access' ? 'danger-full-access' : 'workspace-write'))
  ) {
    throw new Error('Desktop permission selection did not reach the provider.');
  }
  if (turn && permissionMode === 'ask' && params.sandboxPolicy.writableRoots[0] !== params.cwd)
    throw new Error('Workspace-write roots must match this conversation, not the host default.');
}
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const save = () => {
  if (!path) return;
  const durable = deferEmptyThreads
    ? Object.fromEntries(
        Object.entries(threads).filter(([, thread]) => thread.name || thread.turns.length),
      )
    : threads;
  writeFileSync(path, JSON.stringify(durable));
};
const notify = (method, params) => write({ method, params });
const complete = (threadId, status = 'completed') => {
  const thread = threads[threadId];
  const turn = thread.turns.at(-1);
  turn.status = status;
  turn.completedAt = Math.floor(Date.now() / 1000);
  turn.durationMs = Math.max(0, Date.now() - turn.startedAt * 1000);
  if (status === 'completed')
    turn.items.push({
      id: `${turn.id}-reply`,
      type: 'agentMessage',
      text: 'Done. Your desktop work is up to date.',
    });
  save();
  notify('turn/completed', { threadId, turn });
};
const completeWithoutItems = (threadId) => {
  const thread = threads[threadId];
  const turn = thread.turns.at(-1);
  turn.status = 'completed';
  turn.completedAt = Math.floor(Date.now() / 1000);
  turn.durationMs = Math.max(0, Date.now() - turn.startedAt * 1000);
  save();
  notify('turn/completed', { threadId, turn: { ...turn, items: [] } });
};

createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  if (!request.method) {
    const entry = pending.get(JSON.stringify(request.id));
    if (entry) {
      pending.delete(JSON.stringify(request.id));
      notify('serverRequest/resolved', { threadId: entry.threadId, requestId: request.id });
      complete(entry.threadId, request.result?.decision === 'cancel' ? 'interrupted' : 'completed');
    }
    return;
  }
  if (!('id' in request)) return;
  const reply = (result) => write({ id: request.id, result });
  const params = request.params;
  switch (request.method) {
    case 'initialize':
      reply({ userAgent: 'fixture', platformFamily: 'windows', platformOs: 'windows' });
      break;
    case 'account/read':
      if (params.refreshToken !== false)
        throw new Error('Diagnostics must not refresh credentials.');
      reply({
        account:
          process.env.POCKETAGENT_FIXTURE_SIGNED_OUT === '1'
            ? null
            : {
                type: process.env.POCKETAGENT_FIXTURE_AUTH_TYPE ?? 'chatgpt',
                email: 'private-test-account@example.com',
                id: 'private-account-id',
              },
        requiresOpenaiAuth: process.env.POCKETAGENT_FIXTURE_AUTH_TYPE === 'apiKey' ? false : true,
      });
      break;
    case 'config/read':
      reply({ config: { model: 'gpt-6.1-sol', model_provider: null } });
      break;
    case 'account/rateLimits/read':
      if (process.env.POCKETAGENT_FIXTURE_USAGE_CHATGPT_ONLY === '1') {
        write({
          id: request.id,
          error: { code: -32601, message: 'Codex: chatgpt authentication required to read rate limits' },
        });
        break;
      }
      if (process.env.POCKETAGENT_FIXTURE_USAGE_UNSUPPORTED === '1') {
        write({
          id: request.id,
          error: { code: -32601, message: 'Usage is unavailable for this account.' },
        });
        break;
      }
      reply({
        rateLimits: {
          limitId: 'codex',
          primary: {
            usedPercent: process.env.POCKETAGENT_FIXTURE_EXHAUSTED === '1'
              ? 100
              : process.env.POCKETAGENT_FIXTURE_USAGE_UNUSED === '1'
                ? 0
                : 25,
            windowDurationMins: 300,
            resetsAt:
              process.env.POCKETAGENT_FIXTURE_USAGE_WITHOUT_RESET === '1'
                ? null
                : Number(process.env.POCKETAGENT_FIXTURE_USAGE_RESET_AT ?? Math.floor(Date.now() / 1000) + 3600),
          },
          secondary: {
            usedPercent: process.env.POCKETAGENT_FIXTURE_WEEKLY_EXHAUSTED === '1' ? 100 : 60,
            windowDurationMins: 10080,
            resetsAt: Math.floor(Date.now() / 1000) + 86400,
          },
        },
        accountId: 'private-account-id',
      });
      break;
    case 'model/list':
      reply(
        params.cursor
          ? {
              data: [
                {
                  model: 'gpt-5.6-sol',
                  displayName: 'GPT-5.6 Sol',
                  isDefault: false,
                  defaultReasoningEffort: 'medium',
                  supportedReasoningEfforts: [
                    { reasoningEffort: 'low', description: 'Faster responses' },
                    { reasoningEffort: 'medium', description: 'Balanced reasoning' },
                    { reasoningEffort: 'high', description: 'More deliberate reasoning' },
                  ],
                },
              ],
              nextCursor: null,
            }
          : {
              data: [
                {
                  model: 'gpt-6-astra',
                  displayName:
                    process.env.POCKETAGENT_FIXTURE_LONG_MODEL_NAME === '1'
                      ? 'GPT-6 Astra for long-running software development and reasoning tasks'
                      : 'GPT-6 Astra',
                  isDefault: true,
                  defaultReasoningEffort: 'high',
                  supportedReasoningEfforts: [
                    { reasoningEffort: 'low', description: 'Faster responses' },
                    { reasoningEffort: 'medium', description: 'Balanced reasoning' },
                    { reasoningEffort: 'high', description: 'More deliberate reasoning' },
                  ],
                },
              ],
              nextCursor: 'more',
            },
      );
      break;
    case 'thread/start': {
      checkPermissions(params);
      if (
        Object.keys(params).some(
          (key) => !['cwd', 'model', 'sandbox', 'approvalPolicy', 'ephemeral'].includes(key),
        )
      )
        throw new Error('Unexpected thread override.');
      const thread = {
        id: randomUUID(),
        cwd: params.cwd,
        model: params.model,
        ...(params.ephemeral === true ? { ephemeral: true } : {}),
        historyMode: 'legacy',
        turns: [],
        status: { type: 'idle' },
      };
      if (process.env.POCKETAGENT_FIXTURE_HISTORICAL === '1')
        thread.turns.push({
          id: randomUUID(),
          status: 'completed',
          startedAt: 1700000000,
          completedAt: 1700000010,
          durationMs: 10000,
          items: [
            {
              id: randomUUID(),
              type: 'userMessage',
              content: [{ type: 'text', text: 'Historical prompt' }],
            },
            { id: randomUUID(), type: 'agentMessage', text: 'Historical reply' },
          ],
        });
      threads[thread.id] = thread;
      save();
      if (holdUsageThread && thread.ephemeral && thread.model === 'gpt-5.6-luna') {
        holdUsageThread = false;
        replyToUsageThread = () => reply({ thread, ...permissions });
      } else {
        reply({ thread, ...permissions });
      }
      break;
    }
    case 'fixture/hold-usage-thread':
      holdUsageThread = true;
      reply({});
      break;
    case 'fixture/release-usage-thread':
      replyToUsageThread?.();
      replyToUsageThread = undefined;
      reply({});
      break;
    case 'thread/list':
      {
        const sourceKinds = Array.isArray(params.sourceKinds) && params.sourceKinds.length
          ? params.sourceKinds
          : ['cli', 'vscode'];
        reply({
          data: Object.values(threads).filter((thread) => sourceKinds.includes(sourceKind(thread))),
          nextCursor: null,
        });
      }
      break;
    case 'fixture/append-turn': {
      const thread = threads[params.threadId];
      if (!thread) throw new Error('Expected a valid fixture thread.');
      thread.turns.push({
        id: params.turnId,
        status: 'completed',
        startedAt: Math.floor(Date.now() / 1000),
        completedAt: Math.floor(Date.now() / 1000),
        durationMs: 1,
        items: [
          { id: `${params.turnId}-user`, type: 'userMessage', content: [{ type: 'text', text: params.text }] },
          { id: `${params.turnId}-reply`, type: 'agentMessage', text: `${params.text} reply` },
        ],
      });
      thread.updatedAt = Math.floor(Date.now() / 1000);
      save();
      reply({});
      break;
    }
    case 'fixture/set-status': {
      const thread = threads[params.threadId];
      if (!thread) throw new Error('Expected a valid fixture thread.');
      thread.status = params.status;
      save();
      reply({});
      break;
    }
    case 'fixture/request-approval': {
      if (!threads[params.threadId]) throw new Error('Expected a valid fixture thread.');
      write({
        id: 900,
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId: params.threadId,
          turnId: params.turnId ?? 'active-turn',
          itemId: 'approval-item',
          command: 'git status --short',
          cwd: threads[params.threadId].cwd,
          reason: 'Observe an external pending request.',
          availableDecisions: ['accept', 'decline', 'cancel'],
        },
      });
      reply({});
      break;
    }
    case 'fixture/resolve-approval': {
      if (!threads[params.threadId]) throw new Error('Expected a valid fixture thread.');
      notify('serverRequest/resolved', { threadId: params.threadId, requestId: 900 });
      reply({});
      break;
    }
    case 'thread/name/set': {
      const thread = threads[params.threadId];
      if (!thread || !params.name?.trim()) throw new Error('Expected a valid thread and name.');
      thread.name = params.name;
      save();
      reply({});
      break;
    }
    case 'thread/read':
      if (!threads[params.threadId]) {
        write({ id: request.id, error: { code: -32000, message: 'thread not loaded' } });
        break;
      }
      reply({ thread: threads[params.threadId] });
      break;
    case 'thread/resume':
      checkPermissions(params);
      if (params.cwd !== threads[params.threadId].cwd)
        throw new Error('Resumed in the wrong folder.');
      threads[params.threadId].model = params.model;
      reply({ thread: threads[params.threadId], ...permissions });
      break;
    case 'turn/start': {
      checkPermissions(params, true);
      if (process.env.POCKETAGENT_FIXTURE_PROJECT_ERROR === '1') {
        write({
          id: request.id,
          error: {
            code: -32000,
            message: 'Unexpected status 401 unauthorized: you do not have access to the project tied to the API key.',
          },
        });
        break;
      }
      const threadId = params.threadId;
      const thread = threads[threadId];
      if (params.cwd !== thread.cwd) throw new Error('Turn started in the wrong folder.');
      thread.model = params.model;
      if (thread.ephemeral) thread.reasoningEffort = params.effort;
      const text = params.input.find((item) => item.type === 'text')?.text ?? '';
      const turn = {
        id: randomUUID(),
        startedAt: Math.floor(Date.now() / 1000),
        status: 'inProgress',
        items: [{ id: randomUUID(), type: 'userMessage', content: params.input }],
      };
      thread.turns.push(turn);
      save();
      if (text === 'drop-before-ack') {
        process.exit(0);
        break;
      }
      if (text === 'quota-after-accept' || text === 'quota-after-work') {
        reply({ turn });
        if (text === 'quota-after-work') {
          const item = {
            id: randomUUID(),
            type: 'commandExecution',
            command: 'fixture activity only',
            status: 'inProgress',
          };
          turn.items.push(item);
          notify('item/started', { threadId, turnId: turn.id, item });
        }
        setTimeout(() => {
          turn.status = 'failed';
          turn.error = { message: 'Usage limit reached.', codexErrorInfo: 'usageLimitExceeded' };
          turn.completedAt = Math.floor(Date.now() / 1000);
          save();
          notify('turn/completed', { threadId, turn });
        }, 40);
        break;
      }
      reply({ turn });
      notify('turn/started', { threadId, turn });
      if (process.env.POCKETAGENT_FIXTURE_PROJECT_ERROR_AFTER_ACCEPT === '1') {
        setTimeout(() => {
          turn.status = 'failed';
          turn.error = { message: 'Unexpected status 401 unauthorized: you do not have access to the project tied to the API key.' };
          notify('turn/completed', { threadId, turn });
        }, 20);
        break;
      }
      if (text === 'pocketagent-inference-check') {
        setTimeout(() => completeWithoutItems(threadId), 20);
        break;
      }
      if (text === 'drop') {
        setTimeout(() => process.exit(0), 100);
        break;
      }
      if (text === 'hold') break;
      if (text.startsWith('unicode:')) {
        const item = {
          id: randomUUID(),
          type: 'agentMessage',
          text: 'It\u2019s ready \u2014 caf\u00e9 \u6f22\u5b57 \ud83d\ude00.',
        };
        const deliver = () => {
          turn.items.push(item);
          notify('item/agentMessage/delta', {
            threadId,
            turnId: turn.id,
            itemId: item.id,
            delta: item.text,
          });
          complete(threadId);
        };
        if (text === 'unicode:focus') setTimeout(deliver, 1200);
        else deliver();
        break;
      }
      if (text === 'completed-item') {
        const item = {
          id: randomUUID(),
          type: 'agentMessage',
          text: 'Reply delivered as a completed item.',
        };
        reply({ turn });
        setTimeout(() => {
          turn.items.push(item);
          notify('item/completed', { threadId, turnId: turn.id, item });
          completeWithoutItems(threadId);
        }, 20);
        break;
      }
      if (text === 'image') {
        const imagePath = join(thread.cwd, 'fixture-image.png');
        writeFileSync(
          imagePath,
          Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
            'base64',
          ),
        );
        const item = {
          id: randomUUID(),
          type: 'agentMessage',
          text: `Here is the fixture image: ![fixture image](${imagePath})`,
        };
        reply({ turn });
        setTimeout(() => {
          turn.items.push(item);
          complete(threadId);
        }, 20);
        break;
      }
      const itemId = randomUUID();
      const method =
        text === 'questions'
          ? 'item/tool/requestUserInput'
          : text === 'unsupported'
            ? 'item/permissions/requestApproval'
            : 'item/commandExecution/requestApproval';
      const requestId = text === 'questions' ? 'question-request' : 101;
      const details =
        text === 'questions'
          ? {
              questions: [
                {
                  id: 'approach',
                  header: 'Approach',
                  question: 'Which approach should I use?',
                  options: [{ label: 'Minimal', description: 'Smallest practical change.' }],
                },
              ],
            }
          : {
              command: 'git status --short',
              cwd: thread.cwd,
              reason: 'Check the working tree before continuing.',
              availableDecisions: ['accept', 'decline', 'cancel'],
            };
      if (text === 'restricted') {
        details.availableDecisions = ['decline', 'cancel'];
        details.opaqueCredential = 'fixture-private-metadata';
      }
      notify('item/started', {
        threadId,
        turnId: turn.id,
        item: {
          id: itemId,
          type: 'commandExecution',
          command: 'git status --short',
          status: 'inProgress',
        },
      });
      const requestParams = { threadId, turnId: turn.id, itemId, ...details };
      pending.set(JSON.stringify(requestId), { threadId });
      write({ id: requestId, method, params: requestParams });
      if (text === 'resolved')
        setTimeout(() => {
          pending.delete(JSON.stringify(requestId));
          notify('serverRequest/resolved', { threadId, requestId });
          complete(threadId);
        }, 150);
      break;
    }
    case 'turn/steer': {
      const thread = threads[params.threadId];
      const turn = thread.turns.at(-1);
      if (turn.status !== 'inProgress' || turn.id !== params.expectedTurnId) {
        write({
          id: request.id,
          error: { code: -32600, message: 'Expected turn is no longer active.' },
        });
        break;
      }
      if (Object.keys(params).some((key) => !['threadId', 'expectedTurnId', 'input'].includes(key)))
        throw new Error('Unexpected steering policy override.');
      const item = { id: randomUUID(), type: 'userMessage', content: params.input };
      turn.items.push(item);
      save();
      reply({ turnId: turn.id });
      notify('item/completed', { threadId: thread.id, turnId: turn.id, item });
      break;
    }
    case 'turn/interrupt':
      reply({});
      complete(params.threadId, 'interrupted');
      break;
    default:
      write({ id: request.id, error: { code: -32601, message: 'Unsupported fixture method.' } });
  }
});
