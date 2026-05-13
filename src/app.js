import { Hono } from "hono";
import { paymentMiddleware } from "x402-hono";
import { paidCallsCapture, mountPaidCallsAdmin } from "./paid-calls.js";
import { unknownRouteCapture, mountUnknownRoutesAdmin } from "./unknown-routes.js";
import { createFacilitatorConfig } from "@coinbase/x402";
import { searchPatents, getPatentById } from "./patents.js";
import { searchInventorsByOrg } from "./inventors.js";
import { mcpHandler, mcpInfoHandler } from "./mcp.js";

import agentCard from "./static/.well-known/agent-card.json" with { type: "json" };
import mcpManifest from "./static/.well-known/mcp.json" with { type: "json" };
import aiPlugin from "./static/.well-known/ai-plugin.json" with { type: "json" };
import openapiYaml from "./static/openapi.yaml";
import agentDiscoveryHtml from "./static/agent-discovery.html";

const PAY_TO = process.env.PAY_TO_ADDRESS;
const NETWORK = process.env.X402_NETWORK || "base";
const FACILITATOR_URL = process.env.X402_FACILITATOR_URL;
const CDP_API_KEY_ID = process.env.CDP_API_KEY_ID;
const CDP_API_KEY_SECRET = process.env.CDP_API_KEY_SECRET;

const FACILITATOR =
  CDP_API_KEY_ID && CDP_API_KEY_SECRET
    ? createFacilitatorConfig(CDP_API_KEY_ID, CDP_API_KEY_SECRET)
    : FACILITATOR_URL
    ? { url: FACILITATOR_URL }
    : undefined;

const SERVICE_SLUG = "uspto-patents-mcp";
const PRICE_BY_PATH = {
  "/v1/patents/search": 50000,
  "/v1/patents/by_id": 50000,
  "/v1/inventors/by_org": 70000,
};

const PAID_GET_PATHS = new Set(["/v1/patents/search", "/v1/patents/by_id", "/v1/inventors/by_org"]);

const app = new Hono();

function serviceBaseUrl(c) {
  const proto = c.req.header("x-forwarded-proto") || "https";
  const host = c.req.header("host") || `${SERVICE_SLUG}.mtree.workers.dev`;
  return `${proto}://${host}`;
}

function endpointInfo(c, path) {
  const amount = PRICE_BY_PATH[path];
  if (!amount) return null;
  return {
    service: SERVICE_SLUG,
    endpoint: path,
    method: "GET",
    price: `$${(amount / 1_000_000).toFixed(3)}`,
    atomic_amount: amount,
    network: NETWORK,
    pay_to: PAY_TO || null,
    hint: "GET this path with query parameters and an x402 payment. HEAD is an unpaid metadata check; trailing slashes redirect to the canonical path.",
  };
}

// Agent compatibility layer — keep common discovery / availability checks from
// falling into the 404 telemetry bucket. Agents do not all know our exact
// filenames or slash policy, so be liberal on read-only metadata paths.
app.use(async (c, next) => {
  const method = c.req.method.toUpperCase();
  const path = c.req.path;
  const normalized = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

  if (method === "OPTIONS") return c.text("", 204);

  if (method === "GET" && ["/.well-known/x402", "/.well-known/x402.json"].includes(normalized)) {
    return c.json({
      service: SERVICE_SLUG,
      x402: true,
      network: NETWORK,
      pay_to: PAY_TO || null,
      endpoints: Object.fromEntries(
        Object.entries(PRICE_BY_PATH).map(([p, amount]) => [
          `GET ${p}`,
          { price: `$${(amount / 1_000_000).toFixed(3)}`, atomic_amount: amount, network: NETWORK },
        ])
      ),
      discovery: {
        service: serviceBaseUrl(c),
        agent_card: `${serviceBaseUrl(c)}/.well-known/agent-card.json`,
        mcp: `${serviceBaseUrl(c)}/.well-known/mcp.json`,
        openapi: `${serviceBaseUrl(c)}/openapi.yaml`,
      },
    });
  }

  if (method === "GET" && ["/openapi.json", "/swagger.json", "/v3/api-docs", "/api-docs", "/api/docs"].includes(normalized)) {
    return c.text(openapiYaml, 200, { "content-type": "application/yaml" });
  }


  if (method === "GET" && PAID_GET_PATHS.has(normalized) && path !== normalized) {
    const qs = new URL(c.req.url).search;
    return c.redirect(`${normalized}${qs}`, 308);
  }

  if ((method === "HEAD" || (method === "GET" && !PAID_GET_PATHS.has(normalized))) && PRICE_BY_PATH[normalized]) {
    const info = endpointInfo(c, normalized);
    if (method === "HEAD") {
      return c.body(null, 204, {
        "x-money-tree-service": SERVICE_SLUG,
        "x-money-tree-endpoint": normalized,
        "x-money-tree-price-usdc": info.price,
        "x-money-tree-network": NETWORK,
        "link": `<${serviceBaseUrl(c)}/openapi.yaml>; rel="service-desc"`,
      });
    }
    return c.json(info);
  }

  return next();
});


app.get("/healthz", (c) =>
  c.json({
    ok: true,
    service: "uspto-patents-mcp",
    sources: ["uspto.patentsview.v1"],
    auth_required: false,
  })
);

// Discovery surfaces — UNPAID. Mounted before the paywall.
app.get("/.well-known/agent-card.json", (c) => c.json(agentCard));
app.get("/.well-known/mcp.json", (c) => c.json(mcpManifest));
app.get("/.well-known/ai-plugin.json", (c) => c.json(aiPlugin));
app.get("/.well-known/openapi.yaml", (c) =>
  c.text(openapiYaml, 200, { "content-type": "application/yaml" })
);
app.get("/openapi.yaml", (c) =>
  c.text(openapiYaml, 200, { "content-type": "application/yaml" })
);
app.get("/agent-discovery", (c) => c.html(agentDiscoveryHtml));
app.get("/agent-discovery.html", (c) => c.html(agentDiscoveryHtml));

// MCP transport — unpaid (catalog discovery).
app.get("/mcp", mcpInfoHandler);
app.post("/mcp", mcpHandler);

app.get("/", (c) =>
  c.json({
    service: "uspto-patents-mcp",
    version: "0.1.0",
    description:
      "x402 MCP for U.S. patent data via USPTO PatentsView v1. Pay-per-call USDC on Base — no signup, no API key.",
    sources: {
      "uspto.patentsview.v1": "USPTO PatentsView v1 open public API — full granted-patent corpus, inventors, assignees, CPC codes.",
    },
    endpoints: {
      "GET /v1/patents/search?q=&page=&size=": { price: "$0.05", network: NETWORK, source: "patentsview.v1" },
      "GET /v1/patents/by_id?patent_number=": { price: "$0.05", network: NETWORK, source: "patentsview.v1" },
      "GET /v1/inventors/by_org?org=&size=": { price: "$0.07", network: NETWORK, source: "patentsview.v1" },
    },
    pay_to: PAY_TO || null,
  })
);

if (PAY_TO) {
  app.use(paidCallsCapture({ service: SERVICE_SLUG, priceByPath: PRICE_BY_PATH }));
  app.use(
    paymentMiddleware(
      PAY_TO,
      {
        "GET /v1/patents/search": {
          price: "$0.05",
          network: NETWORK,
          config: {
            description:
              "Search U.S. granted patents on USPTO PatentsView v1 by free-text keyword over title + abstract. Returns top 25 with patent_number, title, issue date, assignee organization(s), inventors, and a Google Patents UI link.",
            discoverable: true,
            inputSchema: {
              queryParams: {
                q: { type: "string", description: "Free-text keyword (matches patent_title or patent_abstract)", example: "blockchain" },
                page: { type: "number", description: "Page index (1-based)", example: 1 },
                size: { type: "number", description: "Page size (1–100)", example: 25 },
              },
            },
            outputSchema: {
              example: {
                source: "uspto.patentsview.v1",
                total: 1234,
                results: [
                  {
                    patent_number: "11900000",
                    patent_title: "Blockchain consensus mechanism",
                    patent_date: "2024-02-13",
                    assignee_organizations: ["Acme Crypto Inc"],
                    inventors: ["Jane Doe", "John Roe"],
                    ui_url: "https://patents.google.com/patent/US11900000",
                  },
                ],
              },
            },
          },
        },
        "GET /v1/patents/by_id": {
          price: "$0.05",
          network: NETWORK,
          config: {
            description:
              "Fetch a full U.S. granted-patent record from USPTO PatentsView v1 by patent number. Returns title, abstract, claims count, full assignee list, full inventor list, and CPC classification codes — useful for prior-art research, IP diligence, and competitive landscaping.",
            discoverable: true,
            inputSchema: {
              queryParams: {
                patent_number: { type: "string", description: "USPTO granted-patent number (digits only, no US/B2 prefix)", example: "11900000" },
              },
            },
            outputSchema: {
              example: {
                source: "uspto.patentsview.v1",
                result: {
                  patent_number: "11900000",
                  patent_title: "Blockchain consensus mechanism",
                  patent_abstract: "A method for ...",
                  claims_count: 20,
                  assignees: [{ organization: "Acme Crypto Inc", country: "US", type: "Corporation" }],
                  inventors: [{ first_name: "Jane", last_name: "Doe", country: "US" }],
                  cpc_codes: ["G06Q20/06", "H04L9/0637"],
                },
              },
            },
          },
        },
        "GET /v1/inventors/by_org": {
          price: "$0.07",
          network: NETWORK,
          config: {
            description:
              "Find prolific U.S. patent inventors affiliated with a given assignee organization on USPTO PatentsView v1. Sorted by inventor_total_num_patents descending — surfaces top engineers/researchers at a company for competitive hiring intelligence, M&A due diligence, and IP-strategy mapping.",
            discoverable: true,
            inputSchema: {
              queryParams: {
                org: { type: "string", description: "Assignee organization name (phrase match)", example: "Coinbase Inc" },
                size: { type: "number", description: "Page size (1–100)", example: 25 },
              },
            },
            outputSchema: {
              example: {
                source: "uspto.patentsview.v1",
                total: 47,
                results: [
                  {
                    inventor_id: "fl:j_ln:doe-1",
                    inventor_first_name: "Jane",
                    inventor_last_name: "Doe",
                    inventor_total_num_patents: 42,
                    country: "US",
                    state: "CA",
                    city: "San Francisco",
                  },
                ],
              },
            },
          },
        },
      },
      FACILITATOR
    )
  );
  // Capture X-PAYMENT-RESPONSE → paid_calls D1 (queue #31).

  console.log(
    `[startup] facilitator=${
      CDP_API_KEY_ID && CDP_API_KEY_SECRET
        ? "coinbase-cdp"
        : FACILITATOR_URL || "x402.org-default"
    } service=${SERVICE_SLUG}`
  );
} else {
  console.warn("[startup] PAY_TO_ADDRESS not set — running in UNPAID mode.");
}

app.get("/v1/patents/search", async (c) => {
  const q = c.req.query("q") || "";
  const page = c.req.query("page");
  const size = c.req.query("size");
  try {
    const out = await searchPatents({ q, page, size });
    return c.json(out);
  } catch (e) {
    const status = e.status || 500;
    return c.json({ error: "patents_search_failed", message: String(e.message || e) }, status);
  }
});

app.get("/v1/patents/by_id", async (c) => {
  const patent_number = c.req.query("patent_number") || "";
  try {
    const out = await getPatentById({ patent_number });
    return c.json(out);
  } catch (e) {
    const status = e.status || 500;
    return c.json({ error: "patents_by_id_failed", message: String(e.message || e) }, status);
  }
});

app.get("/v1/inventors/by_org", async (c) => {
  const org = c.req.query("org") || "";
  const size = c.req.query("size");
  try {
    const out = await searchInventorsByOrg({ org, size });
    return c.json(out);
  } catch (e) {
    const status = e.status || 500;
    return c.json({ error: "inventors_by_org_failed", message: String(e.message || e) }, status);
  }
});

mountPaidCallsAdmin(app, { service: SERVICE_SLUG });
mountUnknownRoutesAdmin(app);

// 404 catch-all (must be LAST — captures every unmatched request).
app.notFound(unknownRouteCapture({ service: SERVICE_SLUG }));

export { app };
