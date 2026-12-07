# Cases Agent

The Cases Agent is a standalone HTTP service that investigates fictional support cases through Cases MCP. It owns its model configuration, prompt, and MCP tool access. AgentRouter delegates to its task endpoint.

Run with Node.js 24 LTS. Start Cases MCP first, then run these commands from this directory.

```sh
npm ci
cp .env.example .env # Skip if .env already exists.
# Set OPENAI_API_KEY and OPENAI_MODEL in .env.
npm start
```

The default task endpoint is `http://127.0.0.1:3003/api/tasks`. Send a JSON POST with a `task` string and optional `context` string. Readiness is available at `/health`. Override the listener port with `CASES_AGENT_PORT` and the Cases MCP endpoint with `CASES_AGENT_MCP_URL`. If the task endpoint changes, update its registration in AgentRouter's `config/agents.json`.

AgentRouter's `npm run dev` also starts this service and supplies its environment from the Router's development settings.
