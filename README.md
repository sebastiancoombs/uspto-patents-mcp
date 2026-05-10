# uspto-patents-mcp

Pay-per-call x402 MCP for U.S. patent data via [USPTO PatentsView v1](https://patentsview.org/apis/api-endpoints/). Three GET endpoints, no signup, no API key — settle USDC on Base via x402.

**Live:** https://uspto-patents-mcp.mtree.workers.dev

## Endpoints

| Endpoint | Method | Price | Description |
|---|---|---|---|
| `/v1/patents/search?q=&page=&size=` | GET | $0.05 | Free-text search over `patent_title` + `patent_abstract`. Returns top 25 with `patent_number`, `patent_title`, `patent_date`, assignee organization(s), inventors, and a Google Patents UI link. |
| `/v1/patents/by_id?patent_number=` | GET | $0.05 | Full record by patent number — title, abstract, claims count, assignees (with country + entity type), inventors (with country), CPC classification codes. |
| `/v1/inventors/by_org?org=&size=` | GET | $0.07 | Top inventors at an assignee organization, ranked by `inventor_total_num_patents`. Surfaces prolific engineers/researchers for hiring intel, M&A diligence, IP-strategy mapping. |

## Discovery surfaces

- `/.well-known/agent-card.json` — Google A2A AgentCard
- `/.well-known/mcp.json` — MCP server manifest
- `/.well-known/ai-plugin.json` — OpenAI plugin manifest
- `/openapi.yaml` — OpenAPI 3.1 spec (with `x-pricing` extension)
- `/mcp` — MCP Streamable HTTP transport (JSON-RPC 2.0; `initialize`, `tools/list`, `tools/call`)
- `/agent-discovery` — human-readable docs

## How payment works (x402)

1. First call returns **HTTP 402** with an x402 envelope advertising:
   - `scheme: "exact"`
   - `network: "base"`
   - `asset` = Base USDC contract `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`
   - `maxAmountRequired` in atomic μUSDC (1 USDC = 1,000,000 μUSDC)
   - `payTo: 0x1664530DC2A1CA350B1dbaD1Fc1F1a70c90fe4de`
2. Sign the EXACT-scheme USDC payment, attach as `X-PAYMENT` header, retry the request.
3. Response body is the actual data; `X-PAYMENT-RESPONSE` header confirms settlement.

## Quick start

```bash
# 1) See the 402 envelope
curl -i 'https://uspto-patents-mcp.mtree.workers.dev/v1/patents/search?q=blockchain'

# 2) Pay + retry (any x402-aware client; e.g. coinbase-agentkit, x402-fetch, or hand-rolled)
```

## Source

USPTO PatentsView v1 — `https://search.patentsview.org/api/v1/`. Open public API, no key required. Granted-patent corpus, inventors, assignees, CPC classification.

## Local development

```bash
npm install
npx wrangler secret put PAY_TO_ADDRESS  # your Base USDC receiving address
npx wrangler deploy
```

## License

MIT — see [LICENSE](./LICENSE).
