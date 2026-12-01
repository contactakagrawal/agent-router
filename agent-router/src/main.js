import { z } from 'zod';
import config from '../config/index.js';
import { createApplication } from './app.js';
import { serve } from './http.js';

const port = z.coerce.number().int().min(1).max(65535).parse(process.env.PORT ?? 3000);
try {
  const { app, close } = await createApplication(config);
  try {
    await serve(app, port, 'AgentRouter', close);
  } catch (error) {
    await close();
    throw error;
  }
} catch (error) {
  console.error(JSON.stringify({ event: 'startup.failed', message: error.message }));
  process.exitCode = 1;
}
