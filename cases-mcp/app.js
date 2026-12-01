import { z } from 'zod';
import { detail, mcpApp, readTool } from './mcp-http.js';

const status = z.enum(['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED']);
const orderId = z.string().regex(/^ORD-\d+$/).max(32);
const caseId = z.string().regex(/^CASE-\d+$/).max(32);
const cases = [
  {
    caseId: 'CASE-1001', orderId: 'ORD-1001', title: 'Delivery estimate', status: 'OPEN', priority: 'HIGH',
    createdAt: '2025-01-09', description: 'Customer requested a delivery estimate for the desk lamp.',
    history: [
      { date: '2025-01-09', event: 'Customer requested an estimate.' },
      { date: '2025-01-10', event: 'Support requested an update from fulfillment.' },
    ],
  },
  {
    caseId: 'CASE-1002', orderId: 'ORD-1002', title: 'Address confirmation', status: 'IN_PROGRESS', priority: 'MEDIUM',
    createdAt: '2025-01-10', description: 'Support is reviewing an address confirmation request.',
    history: [{ date: '2025-01-10', event: 'Case assigned to support.' }],
  },
  {
    caseId: 'CASE-1003', orderId: 'ORD-1003', title: 'Invoice request', status: 'RESOLVED', priority: 'LOW',
    createdAt: '2025-01-11', description: 'Customer requested an invoice for the notebooks.',
    history: [{ date: '2025-01-12', event: 'Support supplied the invoice.' }],
  },
  {
    caseId: 'CASE-1004', orderId: null, title: 'Product question', status: 'CLOSED', priority: 'LOW',
    createdAt: '2025-01-12', description: 'Customer asked about product compatibility.',
    history: [{ date: '2025-01-13', event: 'Support answered the product question.' }],
  },
  {
    caseId: 'CASE-1005', orderId: 'ORD-1005', title: 'Shipping options', status: 'OPEN', priority: 'MEDIUM',
    createdAt: '2025-01-13', description: 'Customer asked about available shipping options.',
    history: [{ date: '2025-01-13', event: 'Support received the request.' }],
  },
];

export const casesApp = () => mcpApp('cases', (server) => {
  readTool(server, 'getCases', 'List support cases by exact status and/or associated order ID.', z.strictObject({
    status: status.optional(), orderId: orderId.optional(),
  }), ({ status, orderId }) => ({ cases: cases
    .filter((item) => (!status || item.status === status) && (!orderId || item.orderId === orderId))
    .map(({ history, ...item }) => item) }));
  readTool(server, 'getCaseDetails', 'Look up case details by ID. Use getCaseHistory for the timeline.',
    z.strictObject({ caseId }), ({ caseId }) => {
      const item = cases.find((entry) => entry.caseId === caseId);
      if (!item) return { found: false, caseId };
      const { history, ...details } = item;
      return detail(details, 'case');
    });
  readTool(server, 'getCaseHistory', 'Look up the dated case history by case ID.', z.strictObject({ caseId }),
    ({ caseId }) => {
      const item = cases.find((entry) => entry.caseId === caseId);
      return item ? { found: true, caseId, history: item.history } : { found: false, caseId };
    });
});
