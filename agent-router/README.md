# AgentRouter

AgentRouter is an MIT-licensed Node.js framework that combines direct MCP tool calls with delegation to specialized agents. The example uses fictional orders and support cases. The Router uses the AI SDK to call remote MCP tools, execute local tools, or delegate tasks to independently running agents over HTTP.

```mermaid
flowchart LR
    Client --> API[Express REST API]
    API --> Router[Router Agent]
    Router --> Local[Local tools]
    Router -->|Direct MCP| Orders[Orders MCP server]
    Router -->|REST delegation| Cases[Cases Agent service]
    Cases -->|MCP| Support[Cases MCP server]
    Router --> Trace[Traces and governance]
    subgraph App[AgentRouter process]
      API
      Router
      Local
      Trace
    end
```

The Router uses native AI SDK tool calling to choose from discovered and explicitly allowed MCP tools, registered local tools, configured delegation tools, and an internal governance tool. Orders and Cases run as independent Streamable HTTP services. The Cases Agent runs as a separate HTTP service and owns its own prompt, model, and connection to Cases MCP. Case business logic and fictional data live in Cases MCP.

Orders MCP also includes an [interactive Order summary MCP App](../orders-mcp/README.md#order-summary-mcp-app) for compatible hosts.

## Run locally

Use Node.js 24 LTS and npm. AgentRouter uses AI SDK 7 and its OpenAI and MCP packages, Express 5, Zod 4, Ajv 8, Pino 10, and Vitest 5. The two standalone demo services use the official `@modelcontextprotocol/sdk` v1 package and Streamable HTTP. Each project has its own package manifest and lockfile. [AI SDK agents](https://ai-sdk.dev/docs/reference/ai-sdk-core/tool-loop-agent) · [MCP server SDK](https://ts.sdk.modelcontextprotocol.io/server)

With all four projects in the same parent directory, run these commands from `agent-router/`:

```sh
npm ci
npm ci --prefix ../orders-mcp
npm ci --prefix ../cases-mcp
npm ci --prefix ../cases-agent
cp .env.example .env  # Skip this if .env already exists.
# Set OPENAI_API_KEY and OPENAI_MODEL in .env.
npm run dev
```

The development launcher starts both sibling MCP services, waits for readiness, then starts the Cases Agent on port 3003 and the Router on port 3000. Ctrl-C shuts down all four processes. Services bind to IPv4 loopback.

To start the services independently, run `npm --prefix ../orders-mcp start` and `npm --prefix ../cases-mcp start` in separate terminals, then `npm --prefix ../cases-agent start` and `NODE_ENV=development npm start` in `agent-router/`. Configure the standalone Cases Agent using its own `.env` or deployment environment. If you change a local MCP port, update both the service port setting and its URL in `config/mcp.json`. For separately deployed services, put direct MCP endpoint URLs in `config/mcp.json` and agent endpoints in `config/agents.json` and run `npm start` for the Router alone.

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | | OpenAI credential for chat and live evaluations |
| `OPENAI_MODEL` | `gpt-4.1-mini` | OpenAI model with tool calling and structured output |
| `PORT` | `3000` | Router HTTP port |
| `ORDERS_PORT`, `CASES_PORT` | `3001`, `3002` | Local MCP ports |
| `CASES_AGENT_PORT` | `3003` | Demo Cases Agent port. Match the URL in `config/agents.json` when overriding it. |
| `CASES_AGENT_MCP_URL` | Local Cases MCP URL | Cases MCP endpoint used by the demo agent |
| `ROUTER_MAX_STEPS` | `12` | Maximum Router model steps |
| `ROUTER_TIMEOUT_MS` | `90000` | End-to-end Router deadline in milliseconds |
| `CHECK_CAPABILITY_OVERLAP` | `false` | Set to `true` for one LLM overlap review at startup |
| `GOVERNANCE_WINDOW_MS` | `60000` | Deduplication window in milliseconds, with `0` disabling deduplication |
| `LOG_LEVEL` | `info` | Pino log level |
| `NODE_ENV` | `development` for `npm run dev` | Enables administrative APIs only when explicitly set to development by the launcher or environment |

`GET /health` probes configured MCP dependencies and returns HTTP 503 if any are unavailable. It checks connectivity without making an OpenAI request. A key is required on the first chat request.

## Try the scenarios

Set a fresh conversation ID for the multi-turn example. All example business endpoints are read-only.

```sh
BASE=http://127.0.0.1:3000

chat() {
  curl -sS "$BASE/api/chat" -H 'Content-Type: application/json' -d "$1"
  printf '\n'
}

# A. Direct Orders MCP. Expect ORD-1001 to be PENDING.
chat '{"message":"What is the status of order ORD-1001?"}'

# B. Delegation. Expect case details and history from the Cases Agent.
chat '{"message":"Investigate case CASE-1001 and summarize its history."}'

# C. Hybrid. Expect ORD-1001 → CASE-1001 and ORD-1005 → CASE-1005.
chat '{"message":"Show my pending orders and their associated open support cases."}'

# D. Multi-turn. The second request should retrieve CASE-1001.
chat '{"message":"Show my pending orders.","conversationId":"orders-demo"}'
chat '{"message":"Are there any open cases associated with the first order?","conversationId":"orders-demo"}'

# E. Missing record. Expect an explicit not-found result.
chat '{"message":"What is the status of order ORD-9999?"}'

# F. Runtime outage. Start services independently as shown above, then stop Orders with Ctrl-C.
curl -si "$BASE/health"
chat '{"message":"What is the status of order ORD-1001?"}'

# G. Controlled startup and runtime governance checks.
npm test -- -t 'duplicate MCP IDs|startup review|deduplicates reports'
curl -sS "$BASE/api/governance/issues"
```

Scenario G uses a deterministic tool call in the tests. Those tests maintain their own issue store. The running development server's issues endpoint shows reports made by that server. You can also import the [Postman collection](agent-router.postman_collection.json) and set its `traceId` variable to inspect a chat trace.

Direct execution appears in a trace as a Router-owned `orders_getOrderStatus` span. A case investigation adds a `delegate_cases` span, a `delegation.received` event, and sanitized evidence returned by the Cases Agent. The outbound request includes `X-Request-ID`, `X-Trace-ID`, and `X-Parent-Span-ID` for log correlation. In a hybrid request the Router first gets order IDs, then delegates with those IDs and filters. The Cases Agent returns structured findings, raw MCP evidence, and source references to the Router.

## API and debugging

`POST /api/chat` accepts a nonempty `message` and optionally a `conversationId`. The response includes `requestId`, `conversationId`, `traceId`, and `response`. Sending the response's conversation ID with a follow-up reuses the last 12 turns. Concurrent requests for the same conversation return HTTP 409. Errors contain an `error` object with `code` and `message`.

```sh
curl -sS "$BASE/api/capabilities"
curl -sS "$BASE/api/agents"
curl -sS "$BASE/api/mcp-servers"
curl -sS "$BASE/api/traces/<traceId>"
curl -sS "$BASE/api/governance/issues"
curl -sS "$BASE/health"
```

The five administrative APIs are available in development. Trace events identify agent and tool spans, configured model, prompt and configuration hashes, available capabilities, sanitized input and output, timings, token counts, failures, and governance events. Follow span parents from the Router through delegation to isolate tool selection, arguments, business results, or generation. Raw LLM reasoning and free text are omitted. The final response trace retains its length and recognized fictional record references and statuses. Pino log records use a hashed conversation ID. The example trace allowlist is configured alongside the fictional integrations. Remove it or supply a reviewed policy before connecting services with real data.

## Render an MCP App from a chat response

When a successful direct MCP tool advertises an MCP App, `POST /api/chat` includes an `apps` array alongside the Markdown response and IDs. Each entry has `type: "mcp-app"`, `resourceUrl`, `mimeType`, and the original `toolResult` with its structured data and text fallback. A text-only client can continue reading `response`.

To inspect the example payload, run:

```sh
curl -sS http://127.0.0.1:3000/api/chat \
  -H 'Content-Type: application/json' \
  -d '{"message":"List my pending orders with their order IDs and product names."}' | jq .
```

When the Router calls `orders_getOrders`, expect the app's structured result to contain `ORD-1001` and `ORD-1005` and its resource URL to be `/api/apps/orders_getOrders`. A client loads that URL from AgentRouter in a sandboxed iframe and sends `toolResult` through the MCP Apps host bridge after initialization. The endpoint serves self-contained HTML with a restricted content security policy. The demo allows local filtering in the view. This REST interface does not implement the MCP Apps host bridge or proxy actions from the view.

For Claude Desktop or another compatible MCP Apps client, use the separate [AgentRouter MCP wrapper](../agent-router-mcp/README.md). It forwards prompts to the same chat API and publishes the Orders view through MCP.

## Extend the configuration

Teams can submit a PR that edits the registration JSON. Include the owning team, the tools being granted, and a sample request reviewers can use.

1. Add the MCP server to [config/mcp.json](config/mcp.json) with a unique ID and an owner. AgentRouter uses MCP Streamable HTTP for every server. Set `url` to the team's complete HTTP(S) MCP endpoint. Use a URL without embedded credentials.
2. For direct access, set `exposeToRouter` to `true` and list the exact MCP tool names in `allowedTools`. The model sees tools as `serverId_toolName`.
3. For specialist access, each team deploys its own agent and adds an entry to [config/agents.json](config/agents.json) with its task URL, ID, name, description, and owner. An enabled registration exposes a `delegate_<id>` tool. The team manages its prompt, model, and any MCP tools in its service.
4. Restart the Router to validate registrations and discover direct MCP tools. Missing allowed MCP tools and duplicate server, agent, or Router tool names fail startup. The Router calls remote agents when a request is delegated, so an unavailable specialist can be reported without taking down direct MCP paths.

### Remote agent HTTP contract

AgentRouter sends a JSON POST to the configured URL with a nonempty `task` and a nullable `context` string. It forwards correlation IDs in HTTP headers. For a successful HTTP response, return:

```json
{
  "outcome": "complete",
  "summary": "Result for the requested task.",
  "evidence": []
}
```

Supported outcomes are `complete`, `partial`, `needs_clarification`, and `unavailable`. Evidence is optional. AgentRouter applies the configured timeout and makes no automatic retry. Non-2xx responses and connection failures become tool errors the Router can report to the caller. Use a protected service-to-service route for deployment. The example listener is loopback-only and the Router does not configure outbound credentials.

`reportCapabilityAmbiguity` accepts candidates, a reason, a selected capability or null, and a severity. It validates names against the current registry. The governance store deduplicates reports for the same candidate set and Pino logs record new issues with configuration and request metadata. The reporting tool cannot make configuration changes.

For an on-demand startup review, run:

```sh
CHECK_CAPABILITY_OVERLAP=true npm run dev
```

After MCP discovery, AgentRouter sends the configured model the names, descriptions, and input schemas of Router-visible MCP, local, and delegation tools. It makes one API call, with no tools or conversation data attached. Valid findings are recorded as warnings with `source: "startup"` in `GET /api/governance/issues` and in the logs. Model explanations are redacted like runtime reports. The review can flag likely overlap, and a finding or provider failure allows startup to continue. Duplicate server IDs, agent IDs, and Router tool names still fail deterministic startup validation.

## Add a local Router tool

Use a local tool for trusted, in-process logic such as formatting a report. Define an array of tool registrations in a team file under [agent-tools/](agent-tools/), following [report-tools.js](agent-tools/report-tools.js), and explicitly import and include that array in [agent-tools/index.js](agent-tools/index.js).

Each registration requires a namespaced `name` such as `report_formatSummary`, an `owner`, a boolean `isEnabled`, and an AI SDK `tool()` with a description, Zod input schema, and execute handler. Set `isEnabled: false` to hide the tool from Router discovery and calls. The module still loads at startup, so keep work inside `execute()`.

Enabled tools appear as type `local` in `/api/capabilities`. They share duplicate-name checks, tracing, and the opt-in overlap review with MCP and delegation tools. Restart AgentRouter after editing the registrations.

## Registration field reference

Both files contain arrays of registration objects. Startup validation rejects unknown fields, invalid values, and conflicts between entries.

### MCP server entries in `config/mcp.json`

| Field | Required? | Value |
| --- | --- | --- |
| `id` | Yes | Unique server ID, such as `inventory`. |
| `owner` | Yes | Owning team, such as `inventory-team`. |
| `exposeToRouter` | Yes | Boolean. Use `true` for direct Router access. |
| `url` | Yes | Complete HTTP(S) MCP endpoint, such as `https://inventory.example.com/mcp`. |
| `allowedTools` | Required for direct Router access | Array of exact, unqualified MCP tool names. It must be nonempty when `exposeToRouter` is `true`. |

### Specialist entries in `config/agents.json`

| Field | Required? | Value |
| --- | --- | --- |
| `id` | Yes | Unique agent ID. An enabled agent with ID `inventory` is exposed as `delegate_inventory`. |
| `name` | Yes | Human-readable name. |
| `description` | Yes | Explains to the Router when to delegate. |
| `url` | Yes | Complete HTTP(S) endpoint for the agent’s task API. |
| `timeoutMs` | Optional | HTTP deadline in milliseconds. Defaults to 30,000. |
| `owner` | Yes | Owning team. |
| `enabled` | Optional | Defaults to `true`. Set to `false` to hide the delegation tool from the Router. |

## Test

```sh
npm test
npm run test:e2e
```

Both suites load the demo apps from the sibling MCP projects. The standard suite starts ephemeral HTTP servers and uses a scripted AI SDK model. It requires loopback socket access and no OpenAI credentials. The optional live suite uses OpenAI with isolated loopback services and checks observed tool invocations, expected relationships and facts, and unsupported IDs or statuses. It intentionally stops its own Orders service for the outage scenario. Configure `.env` before running it.

## Repository layout

```text
projects/
├── orders-mcp/   Standalone Orders MCP package
├── cases-mcp/    Standalone Cases MCP package
├── cases-agent/  Standalone Cases Agent service
└── agent-router/
    ├── agent-tools/  Explicitly registered local tools
    ├── config/       Integration registration and execution limits
    ├── prompts/      Router instructions
    ├── src/          API, agent execution, MCP, governance, traces, and memory
    ├── scripts/      Four-service development launcher
    ├── tests/        Keyless automated suite
    └── evaluations/ Optional live OpenAI suite
```

## Limits and roadmap

Conversation memory, traces, and governance issues are bounded in-process and lost on restart. Prompts and traces support diagnosis, while generated summaries can still make factual mistakes. The example uses shared fictional data without customer authentication or tenant isolation. Keep the services local. MCP endpoint URLs and tool definitions are operator-controlled, and the data returned by those tools is treated as untrusted input. Startup requires every configured MCP endpoint to be reachable for discovery. An outage after startup leaves the known capabilities visible so the Router can report unavailable operations and use tools from healthy services.

Potential next steps include CI for the offline suite, a larger factual evaluation set, and OpenTelemetry export from the existing span events.
