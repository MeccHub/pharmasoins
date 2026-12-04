# Connect Any AI Harness to the PharmaSoins Context Graph (`/mcp`)

The **PharmaSoins context graph** (`aipharmagent`) is exposed as a **public, free, read-only, auditable Model Context Protocol (MCP)** endpoint over **Streamable HTTP**. Any pharmacy, developer, or researcher can connect it to their preferred AI client—or fork and self-host the entire stack—while keeping **all patient files strictly local on the pharmacy's work computer**.

---

## Connection Contract

- **Public endpoint:** `https://pharmasoins.ca/mcp` (or `http://127.0.0.1:<port>/mcp` for a local/forked instance of `server.mjs`)
- **Transport:** Streamable HTTP (`HTTP`)
- **Authentication:** No token required for public read-only access (rate-limited per client). Optional `Authorization: Bearer` header for a dedicated reader token or owner `stage_source` writes. **Not OAuth.** Never commit tokens to Git or paste them in public chats.
- **Expected graph ID:** Always call `graph_info` first and verify `contextGraphId === "aipharmagent"`.
- **Authoritative setup file:** [site/llms.txt](../site/llms.txt)

## Read-Only MCP Tools (`server.mjs`)

1. `graph_info` — Confirm server connection and verify `contextGraphId === "aipharmagent"`.
2. `list_topics` — Discover indexed topics and collector freshness.
3. `search_evidence` — Search source-backed clinical excerpts in Shared Working Memory (SWM).
4. `get_evidence` — Retrieve one evidence entity with `sourceQuote`, `sourceDocument`, provenance, and verification status.
5. `search_catalog` — Search indexed guides, laws, standards, and clinical PDFs by title, topic, or source.
6. `get_document` — Retrieve full catalog metadata, official PDF/HTML URLs, and linked claims for a document URI.
7. `search_products` — Look up Santé Canada DPD product records (DIN/DPD, Open Government Licence – Canada v2.0).
8. `search_graph` — Bounded diagnostic triple lookup in SWM.

---

## Harness Configuration Examples

All configuration files in [`docs/examples/mcp/`](examples/mcp/) contain zero secrets and point to `https://pharmasoins.ca/mcp`.

### Claude Code
See [`docs/examples/mcp/claude-code.json`](examples/mcp/claude-code.json):
```json
{
  "mcpServers": {
    "pharmasoins": {
      "type": "http",
      "url": "https://pharmasoins.ca/mcp"
    }
  }
}
```
Or via CLI:
```bash
claude mcp add --transport http pharmasoins https://pharmasoins.ca/mcp
```

### Claude Desktop (Streamable HTTP bridge or supported HTTP config)
See [`docs/examples/mcp/claude-desktop.json`](examples/mcp/claude-desktop.json). Add a dedicated `Authorization: Bearer` header only inside private local settings if using a reader token.

### OpenCode / OpenChamber
See [`docs/examples/mcp/opencode.json`](examples/mcp/opencode.json):
```json
{
  "mcp": {
    "pharmasoins": {
      "type": "remote",
      "url": "https://pharmasoins.ca/mcp",
      "enabled": true
    }
  }
}
```

### Cursor & Generic Streamable HTTP Clients (VS Code, local Ollama / LM Studio bridges)
See [`docs/examples/mcp/cursor.json`](examples/mcp/cursor.json) and [`docs/examples/mcp/generic-streamable-http.json`](examples/mcp/generic-streamable-http.json).

---

## Analyzing Patient Files Locally Without Leaving Your Work Computer

To analyze a consultation file or review an algorithm safely:

1. **Keep patient records strictly local:** Open the patient profile or encrypted local record (`PharmacyVault` / workstation folder) **only inside local tools or a local model on your own hardware** if sending raw file contents.
2. **Send zero patient identifiers to `/mcp`:** Query the **PharmaSoins context graph** only with **general, non-identifying clinical terms** (e.g., `"pharyngite streptocoque criteres PL 67"`, `"warfarine suivi INR INESSS"`, `"conjonctivite bacterienne porteurs lentilles"`).
3. **Inspect provenance every time:** Keep exact `sourceQuote`, `sourceDocument` / official URL, effective date, and verification status (`"automatically curated; not human verified"` vs. pharmacist-verified).

## Catalog Metadata Indexing vs. Local PDFs

The **PharmaSoins context graph** separates **public metadata discovery** from **third-party PDF hosting**:

- Public tools (`search_catalog`, `get_document`) index **document titles, authorities, categories, topics, and official URLs** so any AI harness can immediately locate the exact official guideline or PDF needed for a clinical decision.
- Third-party documents that require a member login or carry no-republication/no-modification restrictions are **indexed by title, authority, and official URL** only—full downloaded PDFs remain on the pharmacist's local work computer and are never redistributed publicly on PharmaSoins servers without explicit authorization from the publisher.
- If you self-host a fork (`git clone` + `node server.mjs`), point any example JSON URL to `http://127.0.0.1:<port>/mcp`.
