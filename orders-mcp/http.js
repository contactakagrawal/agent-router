import { once } from 'node:events';

export async function listen(app, port = 0, host = '127.0.0.1') {
  const server = app.listen(port, host);
  await once(server, 'listening');
  return server;
}

export async function serve(app, port, name, cleanup = async () => {}) {
  const server = await listen(app, port);
  console.log(JSON.stringify({ event: 'listening', service: name, port: server.address().port }));
  const stop = async () => {
    const force = setTimeout(() => server.closeAllConnections(), 5000).unref();
    try {
      await new Promise((resolve) => server.close(resolve));
      await cleanup();
    } finally {
      clearTimeout(force);
    }
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    void stop().catch(() => { process.exitCode = 1; });
  });
  return server;
}
