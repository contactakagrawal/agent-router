import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ordersApp } from '../app.js';
import { listen } from '../http.js';

test('publishes an MCP App and retains the plain Orders tool result', async (t) => {
  const server = await listen(ordersApp());
  const client = new Client({ name: 'orders-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await new Promise((resolve) => server.close(resolve));
  });
  await client.connect(new StreamableHTTPClientTransport(new URL(
    `http://127.0.0.1:${server.address().port}/mcp`,
  )));
  assert.ok(client.getServerCapabilities().extensions?.['io.modelcontextprotocol/ui']);
  const { tools } = await client.listTools();
  assert.equal(tools.length, 3);
  const tool = tools.find(({ name }) => name === 'getOrders');
  assert.equal(tool.annotations.readOnlyHint, true);
  const uri = tool._meta.ui.resourceUri;
  assert.equal(uri, 'ui://orders/order-summary-v3.html');
  const { resources } = await client.listResources();
  assert.ok(resources.some((resource) => resource.uri === uri));
  const { contents: [resource] } = await client.readResource({ uri });
  assert.equal(resource.mimeType, 'text/html;profile=mcp-app');

  const result = await client.callTool({ name: 'getOrders', arguments: {} });
  assert.equal(result.structuredContent.orders.length, 5);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  const pending = await client.callTool({ name: 'getOrders', arguments: { status: 'PENDING' } });
  assert.equal(pending.structuredContent.orders.length, 2);

  verifyView(resource.text, result);
});

function verifyView(html, result) {
  const messages = [];
  const host = { postMessage: (message) => messages.push(message) };
  const makeElement = () => ({
    children: [],
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  });
  const rows = makeElement();
  const filter = {
    options: ['','PENDING'].map((value) => ({ value, text: value })),
    addEventListener(_name, handler) { this.change = handler; },
  };
  const sort = { addEventListener(_name, handler) { this.change = handler; } };
  const status = {};
  const table = {};
  const document = {
    getElementById: (id) => ({ rows, filter, sort, status, table, heading: {} })[id],
    createElement: makeElement,
    documentElement: { style: {} },
    body: {},
  };
  let receive;
  runInNewContext(html.match(/<script>([\s\S]+?)<\/script>/)[1], {
    document,
    window: { parent: host, addEventListener: (_event, handler) => { receive = handler; } },
    ResizeObserver: class { observe() {} },
  });
  const deliver = (data, origin = 'https://host.example') => receive({
    source: host, origin, data: { jsonrpc: '2.0', ...data },
  });
  assert.equal(messages[0].method, 'ui/initialize');
  deliver({ id: 1, result: { protocolVersion: '2026-01-26', hostContext: { theme: 'dark' } } });
  assert.equal(document.documentElement.style.colorScheme, 'dark');
  assert.equal(messages[1].method, 'ui/notifications/initialized');
  deliver({ method: 'ui/notifications/tool-result', params: result }, 'https://unrelated.example');
  assert.equal(rows.children.length, 0);
  deliver({ method: 'ui/notifications/tool-result', params: result });
  assert.equal(rows.children.length, 5);
  const firstId = () => rows.children[0].children[0].children[0].children[0].textContent;
  assert.equal(firstId(), 'ORD-1001');
  const badge = rows.children[0].children[2].children[0];
  assert.equal(badge.className, 'badge');
  assert.equal(badge.attributes['data-status'], 'PENDING');
  const firstDetails = rows.children[0].children[0].children[0].children[1];
  assert.equal(firstDetails.children[1].textContent, 'Desk lamp');
  sort.value = 'newest';
  sort.change();
  assert.equal(firstId(), 'ORD-1005');
  filter.value = 'PENDING';
  filter.change();
  assert.equal(rows.children.length, 2);
  assert.equal(status.textContent, 'Showing 2 of 5 orders.');
  assert.equal(firstId(), 'ORD-1005');
  sort.value = 'product';
  sort.change();
  assert.equal(firstId(), 'ORD-1001');
}
