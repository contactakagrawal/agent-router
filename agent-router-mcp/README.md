# AgentRouter MCP wrapper

A standalone Streamable HTTP server that exposes `ask_agent_router`. The tool forwards a prompt and an optional conversation ID to AgentRouter's existing REST API. It returns the answer, conversation ID, and trace ID. The MCP App displays a filterable table when the result includes the Orders view and displays answer text for other results.

## Run locally

Start `npm run dev` from `agent-router/` first. Then run these commands in `agent-router-mcp/` with Node.js 24 LTS:

```sh
npm ci
cp .env.example .env # Skip if .env already exists.
npm start
```

The MCP URL is `http://127.0.0.1:3004/mcp`. Set `AGENT_ROUTER_URL` if AgentRouter runs elsewhere and `ROUTER_MCP_PORT` to change the wrapper port. The wrapper binds to loopback. AgentRouter owns the OpenAI key and model settings.

For a local browser test, use the [MCP Apps reference host](https://apps.extensions.modelcontextprotocol.io/api/documents/Testing_MCP_Apps.html). Select the wrapper URL and call `ask_agent_router` with:

```json
{"message":"List my pending orders with their order IDs and product names."}
```

Expect a table with ORD-1001 and ORD-1005. Run `npm test` for a keyless MCP integration check.

## Try the date and time MCP App

Restart the wrapper and refresh the tool list in your ChatGPT plugin, or reconnect the Claude connector if it still has the earlier tool list. Open a new chat with the connector enabled and ask **“Use the date and time picker to let me choose a date and time.”**

`pick_date_time` opens the form. When you click **Confirm selection**, the view calls `confirm_date_time` through the MCP host. The wrapper validates the inputs and echoes the selected date and local time in the view. Hosts that accept context updates also receive the selection for the next chat turn. This standalone wrapper example makes no AgentRouter model call and saves no booking.

## Connect Claude Desktop

1. Generate a separate bearer token with `openssl rand -hex 32`, set it as `ROUTER_MCP_TOKEN` in the wrapper's `.env`, and restart the wrapper.
2. Use an approved HTTPS gateway or tunnel to forward traffic to port 3004. The URL must be reachable from Anthropic's infrastructure on HTTPS port 443. Use the wrapper URL ending in `/mcp`.
3. In Claude, add a custom **Web** connector with that URL. Configure **API key** authentication, choose **Authorization: Bearer**, and enter your wrapper token. For company Team or Enterprise accounts, an authorized workspace owner or admin must first add the connector.
4. Enable the connector in Claude Desktop and ask, **“Use AgentRouter to list my pending orders with their order IDs and product names.”**

[Claude connector setup](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

## Connect ChatGPT

Keep `ROUTER_MCP_TOKEN` set for Claude. Add this setting to the wrapper's `.env` and restart the wrapper:

```dotenv
ROUTER_MCP_NO_AUTH_PORT=3005
```

This starts a second listener at `http://127.0.0.1:3005/mcp` for ChatGPT. Port `3004` still requires the existing bearer token. Both listeners bind to loopback. Keep your public ngrok tunnel pointed at `3004` and use ChatGPT Secure MCP Tunnel for the no-auth port.

In an eligible ChatGPT workspace, connect Secure MCP Tunnel to `http://127.0.0.1:3005/mcp`. In **Plugins → Add custom MCP server**, select **Tunnel**, choose that tunnel, and select **No Auth**. Install the plugin, @mention it in a new chat, and ask for the pending orders.

[ChatGPT custom MCP setup](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
