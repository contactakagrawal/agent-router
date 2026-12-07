import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';

const port = z.coerce.number().int().min(1).max(65535);
const ports = [
  port.parse(process.env.ORDERS_PORT ?? 3001),
  port.parse(process.env.CASES_PORT ?? 3002),
  port.parse(process.env.CASES_AGENT_PORT ?? 3003),
  port.parse(process.env.PORT ?? 3000),
];
if (new Set(ports).size !== ports.length) throw new Error('Service ports must be distinct.');
const children = [];
const stopping = new AbortController();

function stop(code) {
  if (stopping.signal.aborted) return;
  process.exitCode = code;
  stopping.abort();
  for (const child of children) child.kill('SIGTERM');
  const kill = setTimeout(() => {
    for (const child of children) child.kill('SIGKILL');
  }, 7000).unref();
  void Promise.all(children.map((child) => child.done)).then(() => clearTimeout(kill));
}

function start(path, usesModel = false) {
  const env = { ...process.env, NODE_ENV: process.env.NODE_ENV ?? 'development' };
  if (!usesModel) delete env.OPENAI_API_KEY;
  const child = spawn(process.execPath, [path], { stdio: 'inherit', env });
  children.push(child);
  child.done = once(child, 'close').catch(() => {});
  child.on('error', () => stop(1));
  child.on('exit', () => stop(1));
  return child;
}

async function ready(port, timeoutMs = 12000) {
  const deadline = AbortSignal.any([stopping.signal, AbortSignal.timeout(timeoutMs)]);
  while (!deadline.aborted) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: deadline });
      if (response.ok) return;
    } catch {
      // Retry until the server is ready or startup is cancelled.
    }
    await delay(100, undefined, { signal: deadline });
  }
  deadline.throwIfAborted();
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
try {
  start('../orders-mcp/index.js');
  start('../cases-mcp/index.js');
  await Promise.all(ports.slice(0, 2).map((port) => ready(port)));
  start('../cases-agent/index.js', true);
  await ready(ports[2]);
  start('src/main.js', true);
  await ready(ports[3], process.env.CHECK_CAPABILITY_OVERLAP === 'true' ? 24000 : 12000);
} catch {
  if (!stopping.signal.aborted) console.error('AgentRouter services did not become ready.');
  stop(1);
}
