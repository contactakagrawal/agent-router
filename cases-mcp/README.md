# Cases MCP

A standalone, read-only MCP service with fictional cases data. It uses the official MCP SDK and Streamable HTTP.

With Node.js 24 LTS, run these commands from this directory:

```sh
npm ci
npm start
```

The MCP endpoint is `http://127.0.0.1:3002/mcp`. Check readiness at `/health`. Set `CASES_PORT` in the shell to change the port.
