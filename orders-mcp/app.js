import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { detail, mcpApp, readTool } from './mcp-http.js';

const appUri = 'ui://orders/order-summary-v3.html';
const appMimeType = 'text/html;profile=mcp-app';
const appHtml = await readFile(new URL('./ui/order-summary.html', import.meta.url), 'utf8');

const status = z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);
const orderId = z.string().regex(/^ORD-\d+$/).max(32);
const orders = [
  { orderId: 'ORD-1001', productName: 'Desk lamp', status: 'PENDING', createdAt: '2025-01-08', quantity: 1 },
  { orderId: 'ORD-1002', productName: 'Keyboard', status: 'IN_PROGRESS', createdAt: '2025-01-09', quantity: 2 },
  { orderId: 'ORD-1003', productName: 'Notebook', status: 'COMPLETED', createdAt: '2025-01-10', quantity: 3 },
  { orderId: 'ORD-1004', productName: 'Monitor stand', status: 'CANCELLED', createdAt: '2025-01-11', quantity: 1 },
  { orderId: 'ORD-1005', productName: 'USB hub', status: 'PENDING', createdAt: '2025-01-12', quantity: 1 },
];

export const ordersApp = () => mcpApp('orders', (server) => {
  readTool(server, 'getOrders', 'List orders in creation order, optionally filtering by exact status.', z.strictObject({
    status: status.optional(),
  }), ({ status }) => ({ orders: orders.filter((order) => !status || order.status === status)
    .map(({ quantity, ...order }) => order) }), { ui: { resourceUri: appUri } });
  server.registerResource('Order summary', appUri, { mimeType: appMimeType }, async () => ({
    contents: [{ uri: appUri, mimeType: appMimeType, text: appHtml }],
  }));
  readTool(server, 'getOrderDetails', 'Look up order details, including quantity, by order ID.', z.strictObject({ orderId }),
    ({ orderId }) => detail(orders.find((order) => order.orderId === orderId), 'order'));
  readTool(server, 'getOrderStatus', 'Look up the current status of one order by order ID.', z.strictObject({ orderId }),
    ({ orderId }) => {
      const order = orders.find((item) => item.orderId === orderId);
      return order ? { found: true, orderId, status: order.status } : { found: false, orderId };
    });
}, { extensions: { 'io.modelcontextprotocol/ui': {} } });
