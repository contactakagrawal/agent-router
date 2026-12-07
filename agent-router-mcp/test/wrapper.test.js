import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import express from 'express';
import { createRouterMcpApp } from '../app.js';
import { listen } from '../http.js';

test('forwards prompts and exposes the Orders app to MCP hosts', async (t) => {
  const upstream = express();
  upstream.use(express.json());
  const orders = [{ orderId: 'ORD-1001', productName: 'Desk lamp', status: 'PENDING' }];
  const received = [];
  upstream.post('/api/chat', (req, res) => {
    received.push(req.body);
    if (req.body.message === 'error') {
      return res.status(503).json({ error: { code: 'MODEL_QUOTA_EXCEEDED' } });
    }
    const showOrders = req.body.message === 'Show pending orders';
    return res.json({
      response: showOrders ? 'ORD-1001 is pending.' : 'CASE-1001 is open.',
      conversationId: 'demo', traceId: 'trace-demo',
      ...(showOrders ? { apps: [{
        type: 'mcp-app', resourceUrl: '/api/apps/orders_getOrders',
        toolResult: { structuredContent: { orders } },
      }] } : {}),
    });
  });
  upstream.get('/api/apps/orders_getOrders', (_req, res) => {
    res.set('content-type', 'text/html;profile=mcp-app').send('<h1>Order summary</h1>');
  });
  const router = await listen(upstream);
  t.after(() => new Promise((resolve) => router.close(resolve)));
  const adapter = await listen(createRouterMcpApp({
    routerUrl: `http://127.0.0.1:${router.address().port}`, token: 'local-test-token',
  }));
  t.after(() => new Promise((resolve) => adapter.close(resolve)));
  const url = new URL(`http://127.0.0.1:${adapter.address().port}/mcp`);
  assert.equal((await fetch(url)).status, 401);
  const privateListener = await listen(createRouterMcpApp({
    routerUrl: `http://127.0.0.1:${router.address().port}`,
  }));
  t.after(() => new Promise((resolve) => privateListener.close(resolve)));
  const privateClient = new Client({ name: 'wrapper-no-auth-test', version: '1.0.0' });
  t.after(() => privateClient.close());
  await privateClient.connect(new StreamableHTTPClientTransport(new URL(
    `http://127.0.0.1:${privateListener.address().port}/mcp`,
  )));
  assert.equal((await privateClient.listTools()).tools[0].name, 'ask_agent_router');

  const client = new Client({ name: 'wrapper-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { authorization: 'Bearer local-test-token' } },
  }));

  assert.ok(client.getServerCapabilities().extensions?.['io.modelcontextprotocol/ui']);
  const { tools: [tool] } = await client.listTools();
  assert.equal(tool.name, 'ask_agent_router');
  const uri = tool._meta.ui.resourceUri;
  const { contents: [view] } = await client.readResource({ uri });
  assert.equal(view.mimeType, 'text/html;profile=mcp-app');
  assert.match(view.text, /Order summary/);

  const pending = await client.callTool({ name: tool.name, arguments: { message: 'Show pending orders' } });
  assert.deepEqual(pending.structuredContent, {
    orders, response: 'ORD-1001 is pending.', conversationId: 'demo', traceId: 'trace-demo',
  });
  const support = await client.callTool({ name: tool.name, arguments: { message: 'Check case', conversationId: 'demo' } });
  assert.deepEqual(received[1], { message: 'Check case', conversationId: 'demo' });
  assert.equal(support.structuredContent.orders, undefined);
  assert.match(support.content[0].text, /CASE-1001 is open/);
  const failure = await client.callTool({ name: tool.name, arguments: { message: 'error' } });
  assert.equal(failure.isError, true);
  assert.match(failure.content[0].text, /HTTP 503 \(MODEL_QUOTA_EXCEEDED\)/);
});


test('opens the date and time picker and echoes a validated submission through MCP', async (t) => {
  const adapter = await listen(createRouterMcpApp({ routerUrl: 'http://127.0.0.1:1' }));
  const client = new Client({ name: 'picker-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await new Promise((resolve) => adapter.close(resolve));
  });
  await client.connect(new StreamableHTTPClientTransport(new URL(
    `http://127.0.0.1:${adapter.address().port}/mcp`,
  )));
  const { tools } = await client.listTools();
  const uri = tools.find(({ name }) => name === 'pick_date_time')._meta.ui.resourceUri;
  const callback = tools.find(({ name }) => name === 'confirm_date_time');
  assert.deepEqual(callback._meta.ui, { resourceUri: uri, visibility: ['app'] });
  assert.match((await client.callTool({ name: 'pick_date_time', arguments: {} })).content[0].text, /picker/);
  const { contents: [view] } = await client.readResource({ uri });
  assert.equal(view.mimeType, 'text/html;profile=mcp-app');
  assert.match(view.text, /type="date"/);
  assert.match(view.text, /type="time"/);

  const messages = [];
  const host = { postMessage: (message) => messages.push(message) };
  const date = { value: '2027-02-28' };
  const time = { value: '16:45' };
  const confirm = { disabled: true };
  const status = {};
  const picker = {
    addEventListener(_event, callback) { this.submit = callback; },
    reportValidity() { return true; },
  };
  let receive;
  runInNewContext(view.text.match(/<script>([\s\S]+?)<\/script>/)[1], {
    window: { parent: host, addEventListener: (_event, handler) => { receive = handler; } },
    document: {
      getElementById: (id) => ({ date, time, confirm, status, picker })[id],
      body: {},
    },
    ResizeObserver: class { observe() {} },
    setTimeout,
    clearTimeout,
  });
  const deliver = (data) => receive({ source: host, origin: 'https://host.example', data: { jsonrpc: '2.0', ...data } });
  assert.equal(messages[0].method, 'ui/initialize');
  deliver({ id: 1, result: { protocolVersion: '2026-01-26', hostCapabilities: { updateModelContext: {} } } });
  picker.submit({ preventDefault() {} });
  const request = messages[2];
  assert.equal(request.method, 'tools/call');
  assert.equal(request.params.name, 'confirm_date_time');
  const result = await client.callTool(request.params);
  assert.deepEqual(result.structuredContent, { date: '2027-02-28', time: '16:45' });
  deliver({ id: request.id, result });
  assert.equal(status.textContent, 'You selected 2027-02-28 at 16:45 (local time).');
  assert.equal(confirm.disabled, false);
  assert.equal(messages[3].method, 'ui/update-model-context');
  const invalid = await client.callTool({
    name: 'confirm_date_time', arguments: { date: '2027-02-30', time: '25:00' },
  });
  assert.equal(invalid.isError, true);
});
