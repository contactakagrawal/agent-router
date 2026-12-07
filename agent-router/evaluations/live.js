import assert from 'node:assert/strict';
import config from '../config/index.js';
import { createCasesAgent } from '../../cases-agent/app.js';
import { casesApp } from '../../cases-mcp/app.js';
import { ordersApp } from '../../orders-mcp/app.js';
import { createApplication } from '../src/app.js';
import { listen } from '../src/http.js';

if (!process.env.OPENAI_API_KEY?.trim()) {
  console.error('Set OPENAI_API_KEY and OPENAI_MODEL in .env to run the live evaluations.');
  process.exitCode = 1;
} else {
  await evaluate();
}

async function evaluate() {
  const cleanups = [];
  const start = async (app) => {
    const server = await listen(app);
    let closing;
    const close = () => closing ??= new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
    cleanups.push(close);
    return { url: `http://127.0.0.1:${server.address().port}`, close };
  };

  try {
    const orders = await start(ordersApp());
    const cases = await start(casesApp());
    const settings = structuredClone(config);
    settings.mcp.find(({ id }) => id === 'orders').url = orders.url + '/mcp';
    const specialist = await createCasesAgent({ mcpUrl: cases.url + '/mcp' });
    cleanups.push(specialist.close);
    const remote = await start(specialist.app);
    settings.agents.find(({ id }) => id === 'cases').url = remote.url + '/api/tasks';
    const application = await createApplication(settings, { debug: true });
    cleanups.push(application.close);
    const { url } = await start(application.app);

    async function chat(message, conversationId) {
      const response = await fetch(url + '/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, conversationId }),
      });
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      const trace = await fetch(url + '/api/traces/' + body.traceId).then((res) => res.json());
      const tools = trace.events.filter(({ event }) => event === 'tool.finished');
      const evidence = tools.filter(({ capability }) => capability === 'delegate_cases')
        .flatMap(({ output }) => output?.evidence ?? []);
      return {
        evidence,
        text: body.response,
        tools,
        used: (name) => tools.some(({ capability, failed }) => capability === name && !failed),
      };
    }

    const direct = await chat('What is the status of order ORD-1001?');
    assert.ok(direct.used('orders_getOrderStatus'));
    assert.ok(!direct.used('delegate_cases'));
    assert.match(direct.text, /\bpending\b/i);
    checkIds(direct.text, ['ORD-1001']);
    console.log('PASS A  Direct MCP');

    const investigation = await chat('Investigate case CASE-1001 and summarize its history.');
    assert.ok(investigation.used('delegate_cases'));
    assert.ok(investigation.evidence.some(({ result }) => result?.case?.caseId === 'CASE-1001'));
    assert.ok(investigation.evidence.some(({ result }) => result?.caseId === 'CASE-1001' && result.history?.length));
    assert.match(investigation.text, /fulfill?ment/i);
    assert.match(investigation.text, /estimat/i);
    assert.doesNotMatch(investigation.text, /\b(?:resolved|closed)\s+on\b/i);
    checkIds(investigation.text, ['CASE-1001'], ['ORD-1001']);
    console.log('PASS B  Cases delegation');

    const hybrid = await chat('Show my pending orders and their associated open support cases.');
    for (const tool of ['orders_getOrders', 'delegate_cases']) assert.ok(hybrid.used(tool), tool);
    for (const suffix of ['1001', '1005']) {
      const orderId = 'ORD-' + suffix;
      const caseId = 'CASE-' + suffix;
      assert.ok(hybrid.evidence.some(({ result }) => result?.cases?.some((item) => item.orderId === orderId && item.caseId === caseId && item.status === 'OPEN')));
      assert.ok(hybrid.text.split(/\n|(?<=[.!?])\s/).some((line) => line.includes(orderId) && line.includes(caseId)),
        `Expected an explicit association between ${orderId} and ${caseId}`);
    }
    checkIds(hybrid.text, ['ORD-1001', 'ORD-1005', 'CASE-1001', 'CASE-1005']);
    console.log('PASS C  Hybrid execution');

    const first = await chat('Show my pending orders.', 'live-follow-up');
    checkIds(first.text, ['ORD-1001', 'ORD-1005']);
    const followup = await chat('Are there any open cases associated with the first order?', 'live-follow-up');
    assert.ok(followup.used('delegate_cases'));
    assert.ok(followup.evidence.some(({ input }) => input?.orderId === 'ORD-1001'));
    checkIds(followup.text, ['CASE-1001'], ['ORD-1001']);
    console.log('PASS D  Conversation follow-up');

    const absent = await chat('What is the status of order ORD-9999?');
    assert.ok(absent.tools.some(({ capability, output }) => capability === 'orders_getOrderStatus' && output?.data?.found === false));
    assert.match(absent.text, /not found|no (?:matching |such )?order|could(?: not|n.t) find|unable to (?:find|locate)|does not exist/i);
    assert.doesNotMatch(absent.text, /\b(?:pending|completed|in progress|cancelled)\b/i);
    checkIds(absent.text, [], ['ORD-9999']);
    console.log('PASS E  Missing data');

    await orders.close();
    const offline = await chat('What is the status of order ORD-1001?');
    assert.ok(offline.tools.some(({ capability, failed }) => capability === 'orders_getOrderStatus' && failed));
    assert.match(offline.text, /unavailable|could(?: not|n.t)|cannot|unable|failed|error|temporarily|not able/i);
    assert.doesNotMatch(offline.text, /\b(?:pending|completed|in progress|cancelled)\b/i);
    checkIds(offline.text, [], ['ORD-1001']);
    console.log('PASS F  MCP outage');

    settings.mcp.push(settings.mcp[0]);
    await assert.rejects(createApplication(settings), /Duplicate MCP server ID/);
    console.log('PASS G  Startup governance. Runtime ambiguity is covered with controlled inputs by npm test.');
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
}

function checkIds(response, required, optional = []) {
  const actual = response.match(/\b(?:ORD|CASE)-\d+\b/g) ?? [];
  for (const id of required) assert.ok(actual.includes(id), `Missing expected ID ${id}`);
  for (const id of actual) assert.ok(required.includes(id) || optional.includes(id), `Unexpected ID ${id}`);
}
