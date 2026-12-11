# MCP server

The API exposes the support tools to MCP clients (Claude Desktop, Cursor,
…) over Streamable HTTP at `POST /mcp` on the same server as the REST API.

## 1. Create a key

```bash
pnpm keys:create --tenant <tenant-uuid> --name "Claude Desktop" \
  --kind read --tools list_tickets,get_policy,search_docs,get_account_status
```

- `--kind read` — read-only tools only.
- `--kind write` — adds `propose_action` (still cannot approve).
- `--kind approver` — adds `approve_action`; requires `--i-am-a-human`.
- `--scopes customers.write` — additionally allows `POST /v1/customers:upsert`.
- `--expires-days N` — optional expiry.

The full key (`sa_live_…`) is printed **once**. Store it now.

## 2. Client configuration

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "support-agent": {
      "type": "http",
      "url": "https://<YOUR_API_HOST>/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_KEY>"
      }
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json` (or the Cursor MCP settings):

```json
{
  "mcpServers": {
    "support-agent": {
      "url": "https://<YOUR_API_HOST>/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_KEY>"
      }
    }
  }
}
```

Replace `<YOUR_API_HOST>` and `<YOUR_KEY>` with your deployment URL and key.
Never commit a real key.

## 3. Available tools

Tools are generated from the server registry; a key only sees the tools it is
allowed to call.

| tool | kind needed | what it does |
|---|---|---|
| `search_docs` | read | semantic search over the company's help docs |
| `get_account_status` | read | account facts for the ticket's customer |
| `list_tickets` | read | recent tickets in the tenant (same projection the agent sees) |
| `get_policy` | read | the company's written support policy |
| `read_audit_log` | read | recent audit entries (only if allow-listed) |
| `propose_action` | write | propose a refund/plan-change/etc. for approval |
| `approve_action` | approver | approve and execute a proposed action |

## 4. Example prompts

- "Which refund requests are waiting on me?" → the client calls
  `list_tickets` (status `waiting_approval`) and `get_policy`.
- "Look up customer acme-corp's plan" → `get_account_status`.
- "Search the docs for SSO setup" → `search_docs`.

## 5. Rules that still apply

- Revoking a key (`pnpm keys:revoke`) kills existing MCP sessions on the next
  tool call — sessions re-authenticate per call.
- `approve_action` still goes through the action state machine; an approved
  action with no live executor reports `executor_unavailable` honestly.
- All calls are audited with the key prefix, actor `mcp`.
