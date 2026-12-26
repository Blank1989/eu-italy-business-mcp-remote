import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { handleRpc, TOOLS } from "../src/worker.js";

const calls = [];
globalThis.fetch = async (url, opts) => {
  calls.push({ url: String(url), headers: opts.headers });
  return new Response(JSON.stringify({ valid: true, ok: true, echo: String(url) }), {
    headers: { "content-type": "application/json" },
  });
};

test("initialize + tools/list expose 9 annotated tools", async () => {
  const init = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, "1.2.3.4");
  assert.equal(init.result.serverInfo.name, "eu-italy-business-mcp-remote");
  const list = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, "1.2.3.4");
  assert.equal(list.result.tools.length, 9);
  for (const t of list.result.tools) {
    assert.ok(t.title, t.name);
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.annotations.destructiveHint, false);
    assert.equal(t.annotations.openWorldHint, true);
  }
});

test("tools/call builds correct upstream URLs/params", async () => {
  const cases = [
    ["validate_eu_vat_number", { vatNumber: "IT00743110157" }, "vies-vat-cheker", "vat=IT00743110157"],
    ["validate_iban", { iban: "IT60 X054 2811 1010 0000 0123 456" }, "iban-validator", "/parse?iban=IT60X0542811101000000123456"],
    ["decode_italian_fiscal_code", { code: "RSSMRA80A01H501U" }, "cf-decoder", "/decode?cf=RSSMRA80A01H501U"],
    ["get_public_holidays", { countryCode: "IT", year: 2026 }, "eu-workdays", "/holidays?country=IT&year=2026"],
    ["count_working_days", { countryCode: "IT", from: "2026-12-24", to: "2026-12-31" }, "eu-workdays", "/workdays"],
    ["find_italian_pa_einvoicing_code", { query: "Comune di Legnago" }, "italy-pa-einvoicing", "/search?"],
    ["find_cheapest_fuel_italy", { city: "Legnago", fuel: "diesel" }, "italy-fuel-prices", "/search?"],
    ["calculate_late_payment_interest", { amount: 10000, dueDate: "2026-09-15", paidDate: "2026-10-30" }, "italy-late-payment", "/calculate?amount=10000"],
    ["check_customer_for_invoicing", { vatCountry: "IT", vatNumber: "00743110157", iban: "IT60X0542811101000000123456" }, "vies-vat-cheker", "vat=IT00743110157"],
  ];
  for (const [name, args, hostPart, urlPart] of cases) {
    calls.length = 0;
    const res = await handleRpc(
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } },
      "5.6.7." + Math.floor(Math.random() * 200)
    );
    assert.ok(!res.result.isError, `${name}: ${JSON.stringify(res.result)}`);
    assert.ok(calls.some((c) => c.url.includes(hostPart) && c.url.includes(urlPart)),
      `${name} upstream: ${calls.map((c) => c.url).join(" | ")}`);
    assert.ok(calls.every((c) => c.headers["x-rapidapi-user"] === "eu-italy-business-mcp-remote"));
    assert.match(res.result.content[0].text, /rapidapi\.com\/bianchiniluka/);
  }
});

test("pages, health, challenge 404, GET /mcp 405", async () => {
  for (const p of ["/", "/privacy", "/terms", "/support"]) {
    const r = await worker.fetch(new Request("https://x.dev" + p), {});
    assert.equal(r.status, 200, p);
    assert.match(await r.text(), /Luca Bianchini|EU &amp; Italy/);
  }
  const h = await worker.fetch(new Request("https://x.dev/health"), {});
  assert.equal((await h.json()).tools, 9);
  const c = await worker.fetch(new Request("https://x.dev/.well-known/openai-apps-challenge"), {});
  assert.equal(c.status, 404);
  const g = await worker.fetch(new Request("https://x.dev/mcp"), {});
  assert.equal(g.status, 405);
  const n = await worker.fetch(new Request("https://x.dev/mcp", {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  }), {});
  assert.equal(n.status, 202);
});

test("rate limit per IP", async () => {
  let last;
  for (let i = 0; i < 12; i++) {
    last = await handleRpc(
      { jsonrpc: "2.0", id: i, method: "tools/call", params: { name: "validate_iban", arguments: { iban: "IT60X0542811101000000123456" } } },
      "9.9.9.9"
    );
  }
  assert.equal(last.result.isError, true);
  assert.match(last.result.content[0].text, /Too many calls|Free limit/);
});

test("proxy secret forwarded per API when env secret is set", async () => {
  calls.length = 0;
  const env = { PROXY_SECRET_IBAN: "test-secret-iban", PROXY_SECRET_VAT: "test-secret-vat" };
  const res = await handleRpc(
    { jsonrpc: "2.0", id: 9, method: "tools/call",
      params: { name: "check_customer_for_invoicing",
        arguments: { vatCountry: "IT", vatNumber: "00743110157", iban: "IT60X0542811101000000123456" } } },
    "8.8.4.4", env
  );
  assert.ok(!res.result.isError, JSON.stringify(res.result));
  const vat = calls.find((c) => c.url.includes("vies-vat-cheker"));
  const iban = calls.find((c) => c.url.includes("iban-validator"));
  assert.equal(vat.headers["x-rapidapi-proxy-secret"], "test-secret-vat");
  assert.equal(iban.headers["x-rapidapi-proxy-secret"], "test-secret-iban");
});

test("short secret alias names used on the live Worker are honoured", async () => {
  const env = {
    PROXY_SECRET_CF: "s-cf", PROXY_SECRET_WORKDAYS: "s-wd", PROXY_SECRET_INTEREST: "s-int",
  };
  const cases = [
    ["decode_italian_fiscal_code", { code: "RSSMRA80A01H501U" }, "cf-decoder", "s-cf"],
    ["get_public_holidays", { countryCode: "IT", year: 2026 }, "eu-workdays", "s-wd"],
    ["calculate_late_payment_interest", { amount: 10000, dueDate: "2026-09-15", paidDate: "2026-10-30" }, "italy-late-payment", "s-int"],
  ];
  for (const [name, args, hostPart, secret] of cases) {
    calls.length = 0;
    const res = await handleRpc(
      { jsonrpc: "2.0", id: 10, method: "tools/call", params: { name, arguments: args } },
      "8.8.8." + Math.floor(Math.random() * 200), env
    );
    assert.ok(!res.result.isError, `${name}: ${JSON.stringify(res.result)}`);
    const c = calls.find((x) => x.url.includes(hostPart));
    assert.equal(c.headers["x-rapidapi-proxy-secret"], secret, name);
  }
});
