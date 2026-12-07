# Orders MCP

A standalone, read-only MCP service with fictional orders data. It uses the official MCP SDK and Streamable HTTP.

With Node.js 24 LTS, run these commands from this directory:

```sh
npm ci
npm start
```

The MCP endpoint is `http://127.0.0.1:3001/mcp`. Check readiness at `/health`. Set `ORDERS_PORT` in the shell to change the port.

## Order summary MCP App

`getOrders` also advertises an interactive Order summary view. Its tool metadata points to `ui://orders/order-summary-v3.html`, an HTML resource that the host renders in a sandbox. The view displays the returned orders and lets users filter by status, sort by date or product, and expand an order by clicking its ID. Ordinary MCP clients still receive the same structured and text results.

To try the view, start Orders MCP and connect an MCP Apps-capable host to its Streamable HTTP endpoint. For a local browser test, follow the [MCP Apps basic-host setup](https://apps.extensions.modelcontextprotocol.io/api/documents/Quickstart.html#4-see-it-in-action). Select `getOrders` and call it with `{}`, then choose **Pending** in the view. Expect five orders initially and two after filtering.

Run `npm test` to check MCP tool discovery, resource retrieval, text fallback, and the view's host-message and filtering behavior. AgentRouter's REST chat returns the text answer and an app payload that a client can render using AgentRouter's view URL. Connecting a host directly to Orders MCP is also useful for testing the view independently.
