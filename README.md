# EU & Italy Business Tools — remote MCP server

Free, no-login **remote MCP server** (Streamable HTTP) by Luca Bianchini,
hosted on Cloudflare Workers. Ten read-only European/Italian business
checks for AI agents:

| Tool | What it does |
|---|---|
| `validate_eu_vat_number` | Live EU VAT validation against official VIES (27 countries) |
| `validate_iban` | SEPA IBAN checksum + parsing |
| `decode_italian_fiscal_code` | Codice fiscale decode/validation |
| `get_public_holidays` | National holidays IT/DE/FR/ES |
| `count_working_days` | Working days between dates IT/DE/FR/ES |
| `find_italian_pa_einvoicing_code` | Codice Univoco Ufficio + PEC for FatturaPA (official IPA directory) |
| `find_cheapest_fuel_italy` | Cheapest fuel stations in Italy (official MIMIT data, daily) |
| `calculate_late_payment_interest` | Statutory interest + €40 recovery (D.Lgs. 231/2002) |
| `calculate_italian_professional_invoice` | Professional invoice totals from a fee, or fee needed for a target net: cassa/rivalsa INPS, IVA, ritenuta, bollo, split payment, netto a pagare (computed locally, deterministic) |
| `check_customer_for_invoicing` | Combined VIES VAT + IBAN customer check |

## Connect

MCP endpoint (Streamable HTTP, stateless, no auth):

```
https://eu-italy-business-mcp-remote.bianchini-luka.workers.dev/mcp
```

Add it as a remote MCP server / connector in ChatGPT, Claude, Cursor,
Claude Code or any MCP client. No account or API key needed.
Fair-use limits: 50 tool calls/day per IP, 10/minute, global daily cap.

Pages on the same domain: `/` (overview), `/privacy`, `/terms`,
`/support`, `/health`.

## Higher volumes

The same checks are REST APIs on RapidAPI (free Basic plan:
500 requests/month each): https://rapidapi.com/bianchiniluka

Local stdio version: `npx -y eu-italy-business-mcp`
(https://github.com/Blank1989/eu-italy-business-mcp).

## Develop / deploy

```bash
node --test        # unit tests (mocked upstream)
npx wrangler dev   # local dev
npx wrangler deploy
```

Single-file Worker (`src/worker.js`), no dependencies. Each tool calls
one of the existing API Workers behind the RapidAPI listings, except
`calculate_italian_professional_invoice`, which is a deterministic
calculation computed locally in the Worker (no upstream call, no
secret); the same calculation is available as a REST API on RapidAPI
for higher volumes.
For OpenAI domain verification, set the Worker variable/secret
`OPENAI_CHALLENGE_TOKEN`; it is served at
`/.well-known/openai-apps-challenge`.

MIT © Luca Bianchini


