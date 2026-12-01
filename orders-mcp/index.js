import { ordersApp } from './app.js';
import { serve } from './http.js';

await serve(ordersApp(), Number(process.env.ORDERS_PORT ?? 3001), 'orders MCP');
