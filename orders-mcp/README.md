# Orders MCP

A standalone, read-only MCP service with fictional orders data. It uses the official MCP SDK and Streamable HTTP.

With Node.js 24 LTS, run these commands from this directory:

```sh
npm ci
npm start
```

The MCP endpoint is `http://127.0.0.1:3001/mcp`. Check readiness at `/health`. Set `ORDERS_PORT` in the shell to change the port.
