// USPTO PatentsView v1 — inventors endpoint.
// Docs: https://patentsview.org/apis/api-endpoints/
// Endpoint: POST https://search.patentsview.org/api/v1/inventor
// No API key required (open public API).

const PATENTSVIEW_BASE =
  "https://search.patentsview.org/api/v1";

const INVENTOR_FIELDS = [
  "inventor_id",
  "inventor_first_name",
  "inventor_last_name",
  "inventor_total_num_patents",
  "inventor_lastknown_country",
  "inventor_lastknown_state",
  "inventor_lastknown_city",
];

async function inventorSearch(qBody, opts = {}) {
  const { fields = INVENTOR_FIELDS, size = 25, page = 1, sort } = opts;
  const body = {
    q: qBody,
    f: fields,
    o: { size: Math.max(1, Math.min(100, Number(size) || 25)), page: Math.max(1, Number(page) || 1) },
  };
  if (sort) body.s = sort;
  const res = await fetch(`${PATENTSVIEW_BASE}/inventor/`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const e = new Error(`PatentsView upstream ${res.status}: ${text.slice(0, 240)}`);
    e.status = res.status === 429 ? 503 : 502;
    throw e;
  }
  return res.json();
}

export async function searchInventorsByOrg({ org, size = 25 }) {
  const orgName = (org || "").toString().trim();
  if (!orgName) {
    const e = new Error("org is required");
    e.status = 400;
    throw e;
  }

  const data = await inventorSearch(
    { _text_phrase: { assignee_organization: orgName } },
    {
      size,
      page: 1,
      fields: INVENTOR_FIELDS,
      sort: [{ inventor_total_num_patents: "desc" }],
    }
  );

  const list = Array.isArray(data?.inventors) ? data.inventors : [];

  return {
    source: "uspto.patentsview.v1",
    query: { org: orgName, size: Number(size) || 25 },
    total: data?.total_inventor_count ?? list.length,
    results: list.map((i) => ({
      inventor_id: i.inventor_id,
      inventor_first_name: i.inventor_first_name,
      inventor_last_name: i.inventor_last_name,
      inventor_total_num_patents: i.inventor_total_num_patents,
      country: i.inventor_lastknown_country || null,
      state: i.inventor_lastknown_state || null,
      city: i.inventor_lastknown_city || null,
    })),
  };
}
