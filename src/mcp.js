// Minimal MCP Streamable HTTP transport (JSON-RPC 2.0 over POST /mcp).
// Mirrors the procure-mcp pattern: unpaid catalog discovery via tools/list;
// tools/call returns the synthetic x402 envelope so an x402-aware client can
// settle and retry against the REST endpoint.

const PROTOCOL_VERSION = "2025-06-18";
const NETWORK = "base";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const TOOLS = [
  {
    name: "patents_search",
    description:
      "Search U.S. granted patents on USPTO PatentsView v1 by free-text keyword over title + abstract. Returns top 25 with patent_number, patent_title, patent_date, assignee organization(s), inventors, and a Google Patents UI link. Useful for prior-art research, competitive landscaping, and IP-due-diligence flows. Costs $0.05 USDC on Base via x402.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        q: { type: "string", description: "Free-text keyword (matches patent_title or patent_abstract)" },
        page: { type: "number", description: "Page index (1-based)" },
        size: { type: "number", description: "Page size (1–100)" },
      },
    },
    _route: "/v1/patents/search",
    _method: "GET",
    _price: "$0.05",
  },
  {
    name: "patents_by_id",
    description:
      "Fetch a full U.S. granted-patent record from USPTO PatentsView v1 by patent number. Returns title, abstract, claims count, full assignee list, full inventor list, and CPC classification codes. Useful for prior-art deep-dives, claim-mapping, and IP licensing diligence. Costs $0.05 USDC on Base via x402.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["patent_number"],
      properties: {
        patent_number: { type: "string", description: "USPTO granted-patent number (digits only, no US/B2 prefix)" },
      },
    },
    _route: "/v1/patents/by_id",
    _method: "GET",
    _price: "$0.05",
  },
  {
    name: "inventors_by_org",
    description:
      "Find prolific U.S. patent inventors affiliated with a given assignee organization on USPTO PatentsView v1. Sorted by inventor_total_num_patents descending — surfaces top engineers/researchers at a company. Useful for competitive hiring intelligence, M&A due diligence, and IP-strategy mapping. Costs $0.07 USDC on Base via x402.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["org"],
      properties: {
        org: { type: "string", description: "Assignee organization name (phrase match)" },
        size: { type: "number", description: "Page size (1–100)" },
      },
    },
    _route: "/v1/inventors/by_org",
    _method: "GET",
    _price: "$0.07",
  },
];

function jsonrpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}
function jsonrpcError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: "2.0", id, error: err };
}

function originFromRequest(c) {
  const url = new URL(c.req.url);
  return `${url.protocol}//${url.host}`;
}

function priceToAtomicUsdc(priceStr) {
  const dollars = Number(String(priceStr).replace(/[^0-9.]/g, ""));
  return String(Math.round(dollars * 1_000_000));
}

function syntheticX402Envelope({ tool, originUrl, payTo }) {
  const resource = `${originUrl}${tool._route}`;
  return {
    x402Version: 1,
    error: "X-PAYMENT header is required",
    accepts: [
      {
        scheme: "exact",
        network: NETWORK,
        maxAmountRequired: priceToAtomicUsdc(tool._price),
        resource,
        description: tool.description,
        mimeType: "application/json",
        payTo: payTo || "0x1664530DC2A1CA350B1dbaD1Fc1F1a70c90fe4de",
        maxTimeoutSeconds: 60,
        asset: BASE_USDC,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
  };
}

async function handleSingle(c, msg) {
  const { id, method, params } = msg || {};

  if (method === "initialize") {
    return jsonrpcResult(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: {
        name: "uspto-patents-mcp",
        version: "0.1.0",
        title: "USPTO Patents MCP (x402)",
      },
      instructions:
        "Pay-per-call MCP for U.S. patent data via USPTO PatentsView v1 (search, by-id, inventors-by-organization). Tools require x402 USDC payment on Base. tools/call returns a 402 envelope; settle X-PAYMENT and retry against the REST endpoint with query params.",
    });
  }

  if (method === "notifications/initialized" || method === "initialized") {
    return null;
  }

  if (method === "tools/list") {
    const tools = TOOLS.map(({ name, description, inputSchema, _price }) => ({
      name,
      description,
      inputSchema,
      annotations: { x402_price: _price, x402_network: "base" },
    }));
    return jsonrpcResult(id, { tools });
  }

  if (method === "tools/call") {
    const toolName = params?.name;
    const tool = TOOLS.find((t) => t.name === toolName);
    if (!tool) return jsonrpcError(id, -32602, `Unknown tool: ${toolName}`);

    const origin = originFromRequest(c);
    const payTo =
      (typeof process !== "undefined" && process.env?.PAY_TO_ADDRESS) || undefined;
    const envelope = syntheticX402Envelope({ tool, originUrl: origin, payTo });

    return jsonrpcResult(id, {
      isError: true,
      content: [
        {
          type: "text",
          text:
            `Payment required: ${tool._price} USDC on Base via x402. ` +
            `Settle the x402 envelope below by signing X-PAYMENT, then ${tool._method} ${origin}${tool._route} with query params.`,
        },
        { type: "text", text: JSON.stringify(envelope, null, 2) },
      ],
      structuredContent: {
        x402: envelope,
        retry_endpoint: `${origin}${tool._route}`,
        retry_method: tool._method,
        price: tool._price,
        network: NETWORK,
      },
    });
  }

  if (method === "ping") return jsonrpcResult(id, {});

  return jsonrpcError(id, -32601, `Method not found: ${method}`);
}

export async function mcpHandler(c) {
  let body;
  try {
    body = await c.req.json();
  } catch {
    return c.json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      400
    );
  }
  if (Array.isArray(body)) {
    const results = [];
    for (const msg of body) {
      const r = await handleSingle(c, msg);
      if (r) results.push(r);
    }
    return c.json(results);
  }
  const r = await handleSingle(c, body);
  if (r === null) return c.body(null, 204);
  return c.json(r);
}

export function mcpInfoHandler(c) {
  return c.json({
    transport: "streamable-http",
    protocolVersion: PROTOCOL_VERSION,
    serverInfo: { name: "uspto-patents-mcp", version: "0.1.0" },
    tools: TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      price: t._price,
      method: t._method,
      route: t._route,
    })),
    note: "POST JSON-RPC 2.0 to this URL (initialize, tools/list, tools/call).",
  });
}
