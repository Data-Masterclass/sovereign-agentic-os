# Governed `query` tool (MCP, Trino)

**What it is:** The **governed query engine** of the OS — a bespoke server that runs read-only
SQL **THROUGH central Trino** over the Iceberg marts (Polaris REST catalog, object storage). It's
called by **os-ui only** (the assistant's and agents' governed data tools, which forward the
caller's principal), so agents query the governed lakehouse as the signed-in user. It is **not**
registered in the LiteLLM MCP gateway (removed 2026-11-30): its NetworkPolicies admit os-ui and
os-ui-worker only, and its MCP tools would run as the shared `query-agent` principal. **OPA gates tool access** at the gateway; **Trino enforces row/column
governance** (the Trino→OPA plugin) on every read. Trino is the **single** query engine — for
both shared marts and personal schemas (`iceberg.personal_<uid>.*`).

## Access
- **Direct HTTP:**
  ```bash
  kubectl -n agentic-os run q --rm -i --restart=Never --image=curlimages/curl:8.11.1 -- \
    curl -sS http://query-tool:8000/query -H "Content-Type: application/json" \
    -d '{"sql":"select order_date, revenue from daily_revenue order by 1"}'
  ```
- **Not via the LiteLLM MCP gateway.** Until 2026-11-30 the chart registered it there as
  `sovereign_query`, but the gateway was never admitted by query-tool's ingress policy, so the
  registration only logged "Timeout while listing tools from sovereign_query". Agents call it
  through os-ui (identity-forwarding `POST /query`); external MCP clients use the OS MCP server
  (`query_data`), which runs as the signed-in user.

## How to use it
- Query the dbt-trino marts, e.g. `analytics.daily_revenue` (the Sales worked example). The
  `list_tables` tool / `show tables` lists the schema's tables.
- Marts are built by **dbt-trino** (Iceberg on Polaris); Metrics, Dashboards and this tool all read the
  SAME tables through Trino, so the numbers can't drift.

## Governance
- **Tool access:** os-ui's data tools are in the OPA grants; the NetworkPolicies admit only os-ui and os-ui-worker.
- **Row/column:** Trino's OPA plugin (package `trino`) applies a **row filter by domain** and a
  **column mask by sensitivity** to every read — a cross-domain read is masked while the owning
  domain sees it. The query forwards the caller's principal so Trino governs the right identity.

## FAQ
**Q: Why Trino only?** Trino is the single governed engine for all marts and personal schemas
(federation, Iceberg read/write/maintenance, OPA row/column). One engine, one SQL dialect, one
governance boundary — no separate personal query engine (removed 2026-06-29).
**Q: Local creds?** With the bundled MinIO (laptop, dev and production today), Trino uses static S3 creds
(Polaris S3 credential vending needs STS, which that setup does not provide). The managed STACKIT profile
(`values.stackit-managed.yaml`) enables vended credentials.
