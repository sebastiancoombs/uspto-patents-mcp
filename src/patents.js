// USPTO PatentsView v1 — patents endpoints.
// Docs: https://patentsview.org/apis/api-endpoints/
// Endpoint: POST https://search.patentsview.org/api/v1/patent
// No API key required (open public API).

const PATENTSVIEW_BASE =
  "https://search.patentsview.org/api/v1";

const PATENT_FIELDS = [
  "patent_number",
  "patent_title",
  "patent_date",
  "patent_abstract",
  "patent_num_claims",
  "assignees",
  "inventors",
  "cpc_current",
];

async function patentSearch(qBody, opts = {}) {
  const { fields = PATENT_FIELDS, size = 25, page = 1, sort } = opts;
  const body = {
    q: qBody,
    f: fields,
    o: { size: Math.max(1, Math.min(100, Number(size) || 25)), page: Math.max(1, Number(page) || 1) },
  };
  if (sort) body.s = sort;
  const res = await fetch(`${PATENTSVIEW_BASE}/patent/`, {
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

function flattenAssignees(assignees) {
  if (!Array.isArray(assignees)) return [];
  return assignees
    .map((a) => a?.assignee_organization || a?.assignee_individual_name_first || a?.assignee_individual_name_last || null)
    .filter(Boolean);
}

function flattenInventors(inventors) {
  if (!Array.isArray(inventors)) return [];
  return inventors.map((i) => {
    const first = i?.inventor_first_name || "";
    const last = i?.inventor_last_name || "";
    const name = `${first} ${last}`.trim();
    return name || null;
  }).filter(Boolean);
}

function flattenCpc(cpc) {
  if (!Array.isArray(cpc)) return [];
  return cpc.map((c) => c?.cpc_subgroup_id || c?.cpc_group_id || c?.cpc_subsection_id).filter(Boolean);
}

export async function searchPatents({ q, page = 1, size = 25 }) {
  const text = (q || "").toString().trim();
  // PatentsView v1 supports _text_any / _text_all on patent_title and patent_abstract.
  // If no q, return most-recent issued patents.
  const filter = text
    ? { _or: [
        { _text_any: { patent_title: text } },
        { _text_any: { patent_abstract: text } },
      ] }
    : { _gte: { patent_date: "2024-01-01" } };

  const data = await patentSearch(filter, {
    size,
    page,
    fields: PATENT_FIELDS,
    sort: [{ patent_date: "desc" }],
  });

  const list = Array.isArray(data?.patents) ? data.patents : [];

  return {
    source: "uspto.patentsview.v1",
    query: { q: text || null, page: Number(page) || 1, size: Number(size) || 25 },
    total: data?.total_patent_count ?? list.length,
    results: list.map((p) => ({
      patent_number: p.patent_number,
      patent_title: p.patent_title,
      patent_date: p.patent_date,
      assignee_organizations: flattenAssignees(p.assignees),
      inventors: flattenInventors(p.inventors),
      ui_url: p.patent_number
        ? `https://patents.google.com/patent/US${p.patent_number}`
        : null,
    })),
  };
}

export async function getPatentById({ patent_number }) {
  const id = (patent_number || "").toString().trim();
  if (!id) {
    const e = new Error("patent_number is required");
    e.status = 400;
    throw e;
  }
  const data = await patentSearch(
    { patent_number: id },
    { size: 1, page: 1, fields: PATENT_FIELDS }
  );
  const list = Array.isArray(data?.patents) ? data.patents : [];
  if (list.length === 0) {
    return {
      source: "uspto.patentsview.v1",
      query: { patent_number: id },
      result: null,
    };
  }
  const p = list[0];
  return {
    source: "uspto.patentsview.v1",
    query: { patent_number: id },
    result: {
      patent_number: p.patent_number,
      patent_title: p.patent_title,
      patent_date: p.patent_date,
      patent_abstract: p.patent_abstract,
      claims_count: p.patent_num_claims,
      assignees: Array.isArray(p.assignees)
        ? p.assignees.map((a) => ({
            organization: a.assignee_organization || null,
            individual_first: a.assignee_individual_name_first || null,
            individual_last: a.assignee_individual_name_last || null,
            country: a.assignee_country || null,
            type: a.assignee_type || null,
          }))
        : [],
      inventors: Array.isArray(p.inventors)
        ? p.inventors.map((i) => ({
            first_name: i.inventor_first_name || null,
            last_name: i.inventor_last_name || null,
            country: i.inventor_country || null,
          }))
        : [],
      cpc_codes: flattenCpc(p.cpc_current),
      ui_url: `https://patents.google.com/patent/US${p.patent_number}`,
    },
  };
}
