import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import config from '../config/index.js';
import { reportTools } from '../agent-tools/report-tools.js';
import { ordersApp } from '../../orders-mcp/app.js';
import { createCasesAgent } from '../../cases-agent/app.js';
import { casesApp } from '../../cases-mcp/app.js';
import { createApplication } from '../src/app.js';
import { validateConfig } from '../src/config.js';
import { listen } from '../src/http.js';
import { ConversationMemory } from '../src/memory.js';

const cleanups = [];
const logger = pino({ level: 'silent' });
const usage = {
  inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 10, text: 10, reasoning: 0 },
};
let callId = 0;
const generated = (content, unified) => ({ content, finishReason: { unified, raw: undefined }, usage });
const answer = (text) => generated([{ type: 'text', text }], 'stop');
const call = (toolName, input) => generated([{
  type: 'tool-call', toolCallId: `call-${++callId}`, toolName, input: JSON.stringify(input),
}], 'tool-calls');
const specialist = (summary) => answer(JSON.stringify({ summary, outcome: 'complete' }));

async function start(app) {
  const server = await listen(app);
  const close = () => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  };
  cleanups.push(close);
  return { close, url: `http://127.0.0.1:${server.address().port}` };
}

async function fixture(doGenerate = [], { debug = true, change = () => {}, localTools } = {}) {
  const orders = await start(ordersApp());
  const cases = await start(casesApp());
  const settings = structuredClone(config);
  settings.mcp[0].url = `${orders.url}/mcp`;
  settings.checkCapabilityOverlap = false;
  const model = new MockLanguageModelV4({ doGenerate });
  const specialist = await createCasesAgent({ mcpUrl: cases.url + '/mcp', model });
  cleanups.push(specialist.close);
  const remote = await start(specialist.app);
  settings.agents[0].url = remote.url + '/api/tasks';
  change(settings);
  const application = await createApplication(settings, { model, debug, logger, localTools });
  cleanups.push(application.close);
  const { url } = await start(application.app);
  const get = (path) => fetch(url + path);
  const chat = (message, conversationId) => fetch(url + '/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, conversationId }),
  });
  return { get, chat, model, orders, cases, remote };
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('startup and capability governance', () => {
  it('requires a literal HTTP endpoint in each MCP registration', () => {
    const settings = structuredClone(config);
    expect(validateConfig(settings).mcp[0].url).toBe(config.mcp[0].url);
    settings.mcp[0].url = 'stdio://orders';
    expect(() => validateConfig(settings)).toThrow();
    delete settings.mcp[0].url;
    expect(() => validateConfig(settings)).toThrow();
  });

  it('rejects duplicate agent IDs, invalid endpoints and invalid ownership', () => {
    const settings = structuredClone(config);
    settings.agents.push(settings.agents[0]);
    expect(() => validateConfig(settings)).toThrow('Duplicate agent ID');
    settings.agents.pop();
    settings.agents[0].url = 'stdio://cases';
    expect(() => validateConfig(settings)).toThrow();
    settings.mcp[0].owner = '';
    expect(() => validateConfig(settings)).toThrow();
  });

  it('allows specialist execution overrides and explicit disabling', async () => {
    const { get } = await fixture([], { change: (settings) => {
      Object.assign(settings.agents[0], { enabled: false, timeoutMs: 4000 });
    } });
    const [agent] = await (await get('/api/agents')).json();
    expect(agent).toMatchObject({ enabled: false, timeoutMs: 4000 });
    const capabilities = await (await get('/api/capabilities')).json();
    expect(capabilities.map(({ name }) => name)).not.toContain('delegate_cases');
  });

  it('rejects duplicate MCP IDs before connecting', async () => {
    const settings = structuredClone(config);
    settings.mcp.push(settings.mcp[0]);
    await expect(createApplication(settings, { logger })).rejects.toThrow('Duplicate MCP server ID: orders');
  });

  it('reviews only Router-visible business capabilities when startup review is enabled', async () => {
    const findings = [
      { firstCapability: 'orders_getOrderDetails', secondCapability: 'orders_getOrderStatus', reason: 'A status lookup' },
      { firstCapability: 'orders_getOrders', secondCapability: 'unknown', reason: 'An invalid finding' },
    ];
    const { get, model } = await fixture([answer(JSON.stringify({ findings }))], {
      change: (settings) => { settings.checkCapabilityOverlap = true; },
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    const prompt = JSON.stringify(model.doGenerateCalls[0].prompt);
    expect(prompt).toContain('delegate_cases');
    expect(prompt).toContain('report_formatSummary');
    expect(prompt).toContain('inputSchema');
    expect(prompt).not.toContain('cases_getCases');
    expect(prompt).not.toContain('reportCapabilityAmbiguity');
    expect(model.doGenerateCalls[0].tools ?? []).toHaveLength(0);
    const issues = await (await get('/api/governance/issues')).json();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      source: 'startup', scanId: expect.any(String), severity: 'warning',
      candidates: [{ name: 'orders_getOrderDetails' }, { name: 'orders_getOrderStatus' }],
    });
  });

  it('starts successfully when the model cannot complete the overlap review', async () => {
    const { get, model } = await fixture(() => { throw new Error('Provider unavailable'); }, {
      change: (settings) => { settings.checkCapabilityOverlap = true; },
    });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect((await get('/health')).status).toBe(200);
    expect(await (await get('/api/governance/issues')).json()).toEqual([]);
  });

  it('rejects namespaced tool collisions before connecting', async () => {
    const settings = structuredClone(config);
    settings.mcp.push({ ...settings.mcp[0], id: 'delegate', allowedTools: ['cases'] });
    await expect(createApplication(settings, { logger })).rejects.toThrow('Duplicate Router-visible tool name: delegate_cases');
  });

  it('rejects an enabled local tool that collides with a direct MCP capability', async () => {
    const conflict = { ...reportTools[0], name: 'orders_getOrders' };
    await expect(createApplication(config, { logger, localTools: [conflict] }))
      .rejects.toThrow('Duplicate Router-visible tool name: orders_getOrders');
  });

  it('keeps disabled local tools out of capability discovery and the model tool set', async () => {
    const { get, chat, model } = await fixture([answer('Done.')], {
      localTools: [{ ...reportTools[0], isEnabled: false }],
    });
    const capabilities = await (await get('/api/capabilities')).json();
    expect(capabilities.map(({ name }) => name)).not.toContain('report_formatSummary');
    expect((await chat('Format this report')).status).toBe(200);
    expect(model.doGenerateCalls[0].tools.map(({ name }) => name)).not.toContain('report_formatSummary');
  });

  it('executes an enabled local tool and records its trace', async () => {
    const { get, chat, model } = await fixture([
      call('report_formatSummary', { title: 'Order report', facts: ['An order is pending.'] }),
      answer('## Order report\n\n- An order is pending.'),
    ]);
    const capabilities = await (await get('/api/capabilities')).json();
    expect(capabilities).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'report_formatSummary', type: 'local', owner: 'reporting-team' }),
    ]));
    const response = await chat('Format a report titled Order report with the fact that an order is pending.');
    expect(response.status).toBe(200);
    const { traceId } = await response.json();
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('An order is pending.');
    const trace = await (await get(`/api/traces/${traceId}`)).json();
    expect(trace.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: 'tool.finished', capability: 'report_formatSummary', failed: false }),
    ]));
  });

  it('rejects missing discovered tools', async () => {
    await expect(fixture([], { change: (settings) => settings.mcp[0].allowedTools.push('unknown') }))
      .rejects.toThrow('Configured MCP tool was not discovered: orders.unknown');
  });

  it('publishes only authorized Router capabilities and safe agent metadata', async () => {
    const { get, model } = await fixture();
    expect(model.doGenerateCalls).toHaveLength(0);
    const caps = await (await get('/api/capabilities')).json();
    expect(caps.map(({ name }) => name)).toEqual([
      'orders_getOrders', 'orders_getOrderDetails', 'orders_getOrderStatus', 'delegate_cases',
      'report_formatSummary', 'reportCapabilityAmbiguity',
    ]);
    expect(caps.every(({ type, owner, description }) => type && owner && description)).toBe(true);
    const agents = await (await get('/api/agents')).json();
    expect(agents[0]).toMatchObject({ id: 'cases', enabled: true, timeoutMs: 30000 });
    expect(agents[0]).not.toHaveProperty('instructions');
    expect((await get('/health')).status).toBe(200);
  });

  it('validates candidates and deduplicates reports across requests', async () => {
    const report = { candidateCapabilities: ['orders_getOrders', 'delegate_cases'],
      selectedCapability: 'delegate_cases', severity: 'warning', reason: 'Private report reason' };
    const { chat, get, model } = await fixture([
      call('reportCapabilityAmbiguity', { ...report, selectedCapability: 'unknown' }), answer('Rejected'),
      call('reportCapabilityAmbiguity', report), answer('Recorded'),
      call('reportCapabilityAmbiguity', { ...report, candidateCapabilities: [...report.candidateCapabilities].reverse() }),
      answer('Deduplicated'),
    ]);
    await chat('Invalid report');
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('INVALID_CAPABILITIES');
    const recorded = await (await chat('Record report')).json();
    await chat('Repeat report');
    const issues = await (await get('/api/governance/issues')).json();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ count: 2, requestId: recorded.requestId, severity: 'warning' });
    expect(JSON.stringify(issues)).not.toContain(report.reason);
    const trace = await (await get(`/api/traces/${recorded.traceId}`)).json();
    expect(trace.events.find(({ event }) => event === 'governance.ambiguity')).toMatchObject({
      issueId: issues[0].issueId, configHash: trace.configHash,
    });
  });
});

describe('execution with real MCP and a scripted model', () => {
  it('calls Orders directly and records a sanitized request trace', async () => {
    const { get, chat, model } = await fixture([
      call('orders_getOrderStatus', { orderId: 'ORD-1001' }), answer('ORD-1001 is PENDING. private-customer-text'),
    ]);
    const response = await chat('Status of ORD-1001?');
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(response.headers.get('X-Request-ID')).toBe(body.requestId);
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('PENDING');
    expect(model.doGenerateCalls[0].tools.map(({ name }) => name)).not.toContain('cases_getCases');
    const trace = await (await get(`/api/traces/${body.traceId}`)).json();
    expect(trace.events.filter(({ event }) => event === 'agent.started').map(({ agent }) => agent)).toEqual(['Router Agent']);
    expect(trace.events.find(({ event }) => event === 'tool.finished')).toMatchObject({
      capability: 'orders_getOrderStatus', output: { ok: true, data: { status: 'PENDING' } },
    });
    expect(trace.events.find(({ event }) => event === 'agent.finished').usage.totalTokens).toBe(60);
    expect(JSON.stringify(trace)).not.toContain('private-customer-text');
    expect(trace.events.find(({ event }) => event === 'request.finished').response)
      .toMatchObject({ redacted: true, references: ['ORD-1001', 'PENDING'] });
  });

  it('returns the original MCP App payload and serves its view through AgentRouter', async () => {
    const { get, chat } = await fixture([
      call('orders_getOrders', { status: 'PENDING' }),
      answer('ORD-1001 and ORD-1005 are pending.'),
      call('orders_getOrderStatus', { orderId: 'ORD-1001' }),
      answer('ORD-1001 is pending.'),
    ], { debug: false });
    const response = await chat('List pending orders.');
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.response).toBe('ORD-1001 and ORD-1005 are pending.');
    expect(body.apps).toHaveLength(1);
    const [app] = body.apps;
    expect(app).toMatchObject({
      type: 'mcp-app', resourceUrl: '/api/apps/orders_getOrders', mimeType: 'text/html;profile=mcp-app',
      toolResult: { structuredContent: { orders: [{ orderId: 'ORD-1001' }, { orderId: 'ORD-1005' }] } },
    });
    expect(JSON.parse(app.toolResult.content[0].text)).toEqual(app.toolResult.structuredContent);
    const view = await get(app.resourceUrl);
    expect(view.status).toBe(200);
    expect(view.headers.get('content-type')).toMatch(/^text\/html;\s*profile=mcp-app\b/);
    expect(view.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    expect(await view.text()).toContain('<title>Order summary</title>');
    expect((await get('/api/apps/orders_getOrderStatus')).status).toBe(404);
    expect((await get('/api/apps/delegate_cases')).status).toBe(404);
    const plain = await chat('Check ORD-1001.');
    expect(plain.status).toBe(200);
    expect(await plain.json()).not.toHaveProperty('apps');
  });

  it('delegates case investigations and links child execution to the delegation call', async () => {
    const { get, chat, model } = await fixture([
      call('delegate_cases', { task: 'Investigate CASE-1001', context: null }),
      call('cases_getCaseDetails', { caseId: 'CASE-1001' }),
      call('cases_getCaseHistory', { caseId: 'CASE-1001' }),
      specialist('Support requested an update from fulfillment on 2025-01-10.'),
      answer('CASE-1001 is open. Support requested an update from fulfillment on January 10.'),
    ]);
    const response = await chat('Investigate CASE-1001');
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    const specialistTools = model.doGenerateCalls[1].tools.map(({ name }) => name);
    expect(specialistTools).toEqual(['cases_getCases', 'cases_getCaseDetails', 'cases_getCaseHistory']);
    const trace = await (await get(`/api/traces/${body.traceId}`)).json();
    const delegation = trace.events.find(({ event, capability }) => event === 'tool.started' && capability === 'delegate_cases');
    expect(trace.events.find(({ event }) => event === 'delegation.received'))
      .toMatchObject({ spanId: delegation.spanId, remoteAgent: 'cases', outcome: 'complete' });
    expect(JSON.stringify(model.doGenerateCalls[4].prompt)).toContain('cases_getCaseHistory');
  });

  it('lets the Router respond when a remote agent is unavailable', async () => {
    const { remote, chat, model } = await fixture([
      call('delegate_cases', { task: 'Investigate CASE-1001', context: null }),
      answer('The Cases Agent is unavailable.'),
    ]);
    await remote.close();
    const response = await chat('Investigate CASE-1001');
    expect(response.status).toBe(200);
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('AGENT_FAILED');
  });

  it('combines both domains and retains context across turns', async () => {
    const { chat, model } = await fixture([
      call('orders_getOrders', { status: 'PENDING' }), answer('Pending orders: ORD-1001, ORD-1005.'),
      call('orders_getOrders', { status: 'PENDING' }),
      call('delegate_cases', { task: 'Find open cases for both orders', context: 'ORD-1001, ORD-1005' }),
      call('cases_getCases', { orderId: 'ORD-1001', status: 'OPEN' }),
      call('cases_getCases', { orderId: 'ORD-1005', status: 'OPEN' }),
      specialist('ORD-1001 has CASE-1001 and ORD-1005 has CASE-1005.'),
      answer('ORD-1001: CASE-1001. ORD-1005: CASE-1005.'),
    ]);
    expect((await chat('List pending orders', 'follow-up')).status).toBe(200);
    const response = await chat('Show those orders and their open cases', 'follow-up');
    expect(response.status).toBe(200);
    expect(JSON.stringify(model.doGenerateCalls[2].prompt)).toContain('Pending orders: ORD-1001, ORD-1005.');
    expect(JSON.stringify(model.doGenerateCalls[6].prompt)).toContain('CASE-1005');
    expect((await response.json()).response).toContain('ORD-1005: CASE-1005');
  });

  it('uses prior turn order to resolve a follow-up and delegates the resolved ID', async () => {
    const { chat, model } = await fixture([
      call('orders_getOrders', { status: 'PENDING' }), answer('Pending orders: ORD-1001, ORD-1005.'),
      call('delegate_cases', { task: 'Find open cases for ORD-1001', context: null }),
      call('cases_getCases', { orderId: 'ORD-1001', status: 'OPEN' }),
      specialist('CASE-1001 is open.'), answer('ORD-1001 has one open case, CASE-1001.'),
    ]);
    const first = await (await chat('Show my pending orders')).json();
    const followup = await chat('Are there any open cases associated with the first order?', first.conversationId);
    expect(followup.status).toBe(200);
    expect(JSON.stringify(model.doGenerateCalls[2].prompt)).toContain(first.response);
    expect(JSON.stringify(model.doGenerateCalls[3].prompt)).toContain('Find open cases for ORD-1001');
    expect((await followup.json()).response).toContain('CASE-1001');
  });

  it('distinguishes missing records, invalid input and offline MCP', async () => {
    const { get, chat, model, orders } = await fixture([
      call('orders_getOrderStatus', { orderId: 'ORD-9999' }), answer('Order ORD-9999 was not found.'),
      call('orders_getOrderStatus', { orderId: 'bad' }), answer('Please provide a valid order ID.'),
      call('orders_getOrderStatus', { orderId: 'ORD-1001' }), answer('The Orders service is unavailable.'),
    ]);
    expect((await (await chat('Unknown order')).json()).response).toContain('was not found');
    expect(JSON.stringify(model.doGenerateCalls[1].prompt)).toContain('"found":false');
    expect((await chat('Invalid order')).status).toBe(200);
    expect(JSON.stringify(model.doGenerateCalls[3].prompt)).toContain('INVALID_TOOL_INPUT');
    await orders.close();
    expect((await get('/health')).status).toBe(503);
    expect((await (await chat('Order status')).json()).response).toContain('unavailable');
    expect(JSON.stringify(model.doGenerateCalls[5].prompt)).toContain('MCP_UNAVAILABLE');
  });

  it('records safe provider diagnostics when generation fails before a tool call', async () => {
    const { chat, get } = await fixture(() => {
      throw new APICallError({
        message: 'private provider error details',
        url: 'https://example.invalid',
        requestBodyValues: {},
        statusCode: 429,
        data: { error: { code: null, type: 'insufficient_quota' } },
      });
    });
    const result = await chat('Check order status');
    expect(result.status).toBe(503);
    const { traceId, error } = await result.json();
    expect(error.code).toBe('MODEL_QUOTA_EXCEEDED');
    const trace = await (await get(`/api/traces/${traceId}`)).json();
    expect(trace.events.find(({ event }) => event === 'agent.failed')).toMatchObject({
      error: 'GENERATION_FAILED', providerStatus: 429, providerCode: 'insufficient_quota',
    });
    expect(JSON.stringify(trace)).not.toContain('private provider error details');
  });

  it('handles timeouts with trace identifiers and protects debug endpoints', async () => {
    const { chat, get } = await fixture(({ abortSignal }) => new Promise((_resolve, reject) => {
      abortSignal.addEventListener('abort', () => reject(abortSignal.reason), { once: true });
    }), { debug: false, change: (settings) => { settings.router.timeoutMs = 100; } });
    expect((await get('/api/capabilities')).status).toBe(404);
    const invalid = await chat(' ');
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      requestId: expect.any(String), traceId: expect.any(String),
      conversationId: expect.any(String), error: { code: 'INVALID_REQUEST' },
    });
    const result = await chat('Time out');
    expect(result.status).toBe(504);
    expect(await result.json()).toMatchObject({
      traceId: expect.any(String), conversationId: expect.any(String), error: { code: 'REQUEST_TIMEOUT' },
    });
  });
});

it('bounds memory and serializes requests per conversation', async () => {
  const memory = new ConversationMemory(1, 1);
  let finish;
  const first = memory.turn('one', 'first', () => new Promise((resolve) => { finish = resolve; }));
  await expect(memory.turn('one', 'parallel', () => '')).rejects.toMatchObject({ code: 'CONVERSATION_BUSY' });
  finish('response');
  await first;
  await memory.turn('one', 'second', (messages) => {
    expect(messages.map(({ content }) => content)).toEqual(['first', 'response', 'second']);
    return 'second response';
  });
  await memory.turn('two', 'new', () => 'response');
  expect(memory.conversations.has('one')).toBe(false);
});
