import { casesApp } from './app.js';
import { serve } from './http.js';

await serve(casesApp(), Number(process.env.CASES_PORT ?? 3002), 'cases MCP');
