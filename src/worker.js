// EU & Italy Business Tools — remote MCP server (Streamable HTTP, stateless).
// Free, no login, read-only tools. Each tool calls one of Luca Bianchini's
// existing Cloudflare Workers (the same backends behind his RapidAPI
// listings) with an internal marker header. Rate limits are per-IP,
// best-effort in-memory (per isolate), plus a global daily cap; the
// Cloudflare free plan itself is the hard cost ceiling (no overage billing).

const VERSION = "1.1.0";
const PROTOCOL = "2025-03-26";
const RAPIDAPI_PROFILE = "https://rapidapi.com/bianchiniluka";
const SUPPORT_EMAIL = "bianchini.luka@gmail.com";

const UPSTREAM = {
  vat: "https://vies-vat-cheker.bianchini-luka.workers.dev",
  iban: "https://iban-validator.bianchini-luka.workers.dev",
  fiscalCode: "https://cf-decoder.bianchini-luka.workers.dev",
  workingDays: "https://eu-workdays.bianchini-luka.workers.dev",
  ipa: "https://italy-pa-einvoicing-directory-api.bianchini-luka.workers.dev",
  fuel: "https://italy-fuel-prices-api.bianchini-luka.workers.dev",
  latePayment: "https://italy-late-payment-interest-api.bianchini-luka.workers.dev",
};

const LISTINGS = {
  vat: "https://rapidapi.com/bianchiniluka/api/eu-vat-validator-vies",
  iban: "https://rapidapi.com/bianchiniluka/api/iban-validator8",
  fiscalCode: "https://rapidapi.com/bianchiniluka/api/italian-fiscal-code-decoder",
  workingDays: "https://rapidapi.com/bianchiniluka/api/eu-working-days-holidays",
  ipa: "https://rapidapi.com/bianchiniluka/api/italy-pa-e-invoicing-directory-api",
  fuel: "https://rapidapi.com/bianchiniluka/api/italy-fuel-prices-api",
  latePayment: "https://rapidapi.com/bianchiniluka/api/italy-eu-late-payment-interest-api",
  euCompliance: "https://rapidapi.com/bianchiniluka/api/eu-compliance-api",
  professionalInvoice: "https://rapidapi.com/bianchiniluka/api/italy-professional-invoice-totals-api",
};

// Per-API RapidAPI proxy secrets (Worker secrets, never in code). When the
// matching secret is set here, upstream calls carry X-RapidAPI-Proxy-Secret
// so they keep working after the backend Worker enforces the same secret
// (strong RapidAPI protection). Set the secret HERE first, then on the
// backend: the backend fallback accepts the header, so there is no break.
// Service bindings to the backend Workers (same account): fetch() to a
// same-account workers.dev URL is blocked by Cloudflare (error 1042), so
// upstream calls must go through bindings when available.
// Alias lists: the live Worker secrets/bindings were created with the short
// names (PROXY_SECRET_CF, PROXY_SECRET_WORKDAYS, PROXY_SECRET_INTEREST), so
// accept both spellings instead of forcing a re-paste of every secret.
const SERVICE_BINDING = {
  vat: ["SVC_VAT"],
  iban: ["SVC_IBAN"],
  fiscalCode: ["SVC_FISCAL_CODE", "SVC_CF"],
  workingDays: ["SVC_WORKING_DAYS", "SVC_WORKDAYS"],
  ipa: ["SVC_IPA", "SVC_FATTURAPA"],
  fuel: ["SVC_FUEL"],
  latePayment: ["SVC_LATE_PAYMENT", "SVC_INTEREST"],
};

const PROXY_SECRET_ENV = {
  vat: ["PROXY_SECRET_VAT"],
  iban: ["PROXY_SECRET_IBAN"],
  fiscalCode: ["PROXY_SECRET_CF", "PROXY_SECRET_FISCAL_CODE"],
  workingDays: ["PROXY_SECRET_WORKDAYS", "PROXY_SECRET_WORKING_DAYS"],
  ipa: ["PROXY_SECRET_IPA"],
  fuel: ["PROXY_SECRET_FUEL"],
  latePayment: ["PROXY_SECRET_INTEREST", "PROXY_SECRET_LATE_PAYMENT"],
};

function envFirst(env, names) {
  if (!env) return undefined;
  for (const n of names) if (env[n]) return env[n];
  return undefined;
}

const str = (description) => ({ type: "string", description });
const num = (description) => ({ type: "number", description });
const int = (description) => ({ type: "integer", description });

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

async function upstream(api, path, query = {}, env) {
  const url = new URL(UPSTREAM[api] + path);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  let res;
  try {
    const headers = { "x-rapidapi-user": "eu-italy-business-mcp-remote", accept: "application/json" };
    const proxySecret = envFirst(env, PROXY_SECRET_ENV[api]);
    if (proxySecret) headers["x-rapidapi-proxy-secret"] = proxySecret;
    const init = { headers, signal: AbortSignal.timeout(15000) };
    const binding = envFirst(env, SERVICE_BINDING[api]);
    res = binding ? await binding.fetch(url, init) : await fetch(url, init);
  } catch (err) {
    throw new Error(`Upstream service unavailable (${api}): ${err.message}. Try again shortly, or use the API directly: ${LISTINGS[api]}`);
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 1000) }; }
  if (!res.ok && res.status >= 500) {
    throw new Error(`Upstream service error (${api}, HTTP ${res.status}). Try again shortly, or use the API directly: ${LISTINGS[api]}`);
  }
  if (res.status === 401 || res.status === 403) {
    // Auth failure is our configuration problem, not user input: surface it
    // as a tool error instead of a fake-success payload.
    throw new Error(`Upstream authorization error (${api}, HTTP ${res.status}). Use the API directly: ${LISTINGS[api]}`);
  }
  // 4xx bodies carry useful validation detail (e.g. why an IBAN is invalid):
  // return them as data so the model can explain, not as transport errors.
  return data;
}

function withNote(api, data) {
  if (data && typeof data === "object" && !Array.isArray(data)) {
    return {
      ...data,
      _freeRemoteMcp: `Free remote MCP by Luca Bianchini (rate-limited). For higher volumes and SLA use the API on RapidAPI (free Basic plan: 500 requests/month): ${LISTINGS[api]}`,
    };
  }
  return data;
}

// ---- Italian professional invoice totals (deterministic, computed locally) ----
// Same calculation as the Italy Professional Invoice Totals API worker:
// no upstream call and no secret needed. Reference calculation only,
// not tax advice.
const cents = (eur) => Math.round(eur * 100);
const eur = (c) => Math.round(c) / 100;
const pctOf = (baseCents, rate) => Math.round(baseCents * rate / 100);
const truthy = (v, dflt = false) => v === undefined || v === null ? dflt :
  typeof v === "boolean" ? v :
  ["true", "1", "yes", "si", "sì"].includes(String(v).toLowerCase());

function invoiceNum(v, name, { min = 0, max = 1e9, required = false, dflt } = {}) {
  if (v === undefined || v === null || v === "") {
    if (required) throw new Error(`${name} is required`);
    return dflt;
  }
  const n = typeof v === "number" ? v : Number(String(v).replace(",", "."));
  if (!Number.isFinite(n) || n < min || n > max)
    throw new Error(`${name} must be a number between ${min} and ${max}`);
  return n;
}

export function calculateProfessionalInvoice(input = {}) {
  const fee = invoiceNum(input.fee, "fee", { required: true, max: 10000000 });
  const vatRate = invoiceNum(input.vatRate, "vatRate", { max: 100, dflt: 22 });
  const fundRate = invoiceNum(input.professionalFundRate, "professionalFundRate", { max: 20, dflt: 0 });
  const inpsRate = invoiceNum(input.inpsRechargeRate, "inpsRechargeRate", { max: 20, dflt: 0 });
  const whRate = invoiceNum(input.withholdingRate, "withholdingRate", { max: 100, dflt: 20 });
  const expenses = invoiceNum(input.taxableExpenses, "taxableExpenses", { max: 10000000, dflt: 0 });
  if (fundRate > 0 && inpsRate > 0)
    throw new Error("Use either professionalFundRate (cassa) or inpsRechargeRate (rivalsa INPS), not both");

  const applyWithholding = truthy(input.applyWithholding, true);
  const splitPayment = truthy(input.splitPayment, false);
  const chargeStamp = truthy(input.chargeStampDutyToClient, true);
  const stampMode = String(input.stampDuty || "auto").toLowerCase();
  if (!["auto", "true", "false"].includes(stampMode))
    throw new Error("stampDuty must be auto, true or false");

  const feeC = cents(fee), expC = cents(expenses);
  const fundC = pctOf(feeC, fundRate);
  const inpsC = pctOf(feeC, inpsRate);
  const vatBaseC = feeC + expC + fundC + inpsC;
  const vatC = pctOf(vatBaseC, vatRate);
  // Agenzia Entrate: INPS recharge is in the withholding base; the
  // professional-order fund recharge is not.
  const whBaseC = feeC + expC + inpsC;
  const whC = applyWithholding ? pctOf(whBaseC, whRate) : 0;
  const stampRequired = vatRate === 0 && vatBaseC > 7747;
  const stampApplies = stampMode === "true" || (stampMode === "auto" && stampRequired);
  const stampC = stampApplies && chargeStamp ? 200 : 0;
  const grossC = vatBaseC + vatC + stampC;
  const splitVatC = splitPayment ? vatC : 0;
  const netC = grossC - whC - splitVatC;

  return {
    currency: "EUR",
    inputs: {
      fee: eur(feeC), taxableExpenses: eur(expC), vatRate,
      professionalFundRate: fundRate, inpsRechargeRate: inpsRate,
      withholdingRate: applyWithholding ? whRate : 0,
      splitPayment, stampDuty: stampMode, chargeStampDutyToClient: chargeStamp,
    },
    professionalFund: eur(fundC),
    inpsRecharge: eur(inpsC),
    vatBase: eur(vatBaseC),
    vat: eur(vatC),
    withholdingBase: eur(whBaseC),
    withholdingTax: eur(whC),
    stampDutyRequired: stampRequired,
    stampDutyCharged: eur(stampC),
    grossTotal: eur(grossC),
    splitPaymentVatWithheldByClient: eur(splitVatC),
    netPayable: eur(netC),
    notes: [
      "Cassa previdenziale and rivalsa INPS are included in the VAT base.",
      "Rivalsa INPS is included in the withholding base; cassa professionale is not.",
      "Stamp duty: EUR 2 for VAT-exempt/out-of-scope invoices over EUR 77.47 (check the applicable Natura code).",
      "Reference calculation only; verify regime, rates and exemptions with your accountant.",
    ],
  };
}

export function professionalInvoiceFromNet(input = {}) {
  const target = invoiceNum(input.netPayable, "netPayable", { required: true, max: 10000000 });
  // Binary search on fee cents; the calculation is monotonic in fee.
  let lo = 0, hi = Math.max(cents(target) * 3, 100000);
  for (let i = 0; i < 60; i++) {
    const mid = Math.floor((lo + hi) / 2);
    const r = calculateProfessionalInvoice({ ...input, fee: eur(mid) });
    if (cents(r.netPayable) < cents(target)) lo = mid + 1; else hi = mid;
  }
  const result = calculateProfessionalInvoice({ ...input, fee: eur(lo) });
  return { targetNetPayable: target, requiredFee: eur(lo), ...result };
}

export const TOOLS = [
  {
    name: "validate_eu_vat_number",
    title: "Validate EU VAT number (VIES)",
    description:
      "Validate an EU VAT number in real time against the official VIES system (27 EU countries). " +
      "Use before invoicing a European business customer or applying reverse charge. " +
      "Returns validity and, when VIES provides it, the registered company name and address.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        countryCode: str("Two-letter EU country code, e.g. IT, DE, FR. Optional if vatNumber starts with the country prefix."),
        vatNumber: str("VAT number, with or without country prefix, e.g. 00743110157 or IT00743110157."),
      },
      required: ["vatNumber"],
    },
    async run(args, env) {
      let { countryCode, vatNumber } = args;
      vatNumber = String(vatNumber).replace(/[\s.-]/g, "").toUpperCase();
      const prefix = vatNumber.match(/^[A-Z]{2}/)?.[0];
      if (!countryCode && prefix && !/^\d/.test(vatNumber)) countryCode = prefix;
      if (!countryCode) throw new Error("countryCode is required when vatNumber has no country prefix.");
      countryCode = countryCode.toUpperCase();
      if (!vatNumber.startsWith(countryCode)) vatNumber = countryCode + vatNumber;
      return withNote("vat", await upstream("vat", "/check", { vat: vatNumber }, env));
    },
  },
  {
    name: "validate_iban",
    title: "Validate and parse IBAN",
    description:
      "Validate and parse a SEPA IBAN: mod-97 checksum, country, check digits, bank/branch codes and account number. " +
      "Use before paying a supplier or storing bank details.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: { iban: str("IBAN, spaces allowed, e.g. IT60 X054 2811 1010 0000 0123 456.") },
      required: ["iban"],
    },
    async run(args, env) {
      return withNote("iban", await upstream("iban", "/parse", {
        iban: String(args.iban).replace(/\s/g, "").toUpperCase(),
      }, env));
    },
  },
  {
    name: "decode_italian_fiscal_code",
    title: "Decode Italian codice fiscale",
    description:
      "Decode and validate an Italian codice fiscale (personal tax code): date and place of birth, gender and checksum validity. " +
      "Use when onboarding Italian customers/employees or sanity-checking personal data.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: { code: str("16-character codice fiscale, e.g. RSSMRA80A01H501U.") },
      required: ["code"],
    },
    async run(args, env) {
      return withNote("fiscalCode", await upstream("fiscalCode", "/decode", {
        cf: String(args.code).trim().toUpperCase(),
      }, env));
    },
  },
  {
    name: "get_public_holidays",
    title: "Public holidays (IT, DE, FR, ES)",
    description:
      "List national public holidays for a year in Italy, Germany, France or Spain. " +
      "Use for delivery-date, payroll and deadline planning.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        countryCode: { type: "string", enum: ["IT", "DE", "FR", "ES"], description: "Country code." },
        year: int("Four-digit year, e.g. 2026."),
      },
      required: ["countryCode", "year"],
    },
    async run(args, env) {
      return withNote("workingDays", await upstream("workingDays", "/holidays", {
        country: args.countryCode, year: args.year,
      }, env));
    },
  },
  {
    name: "count_working_days",
    title: "Count working days (IT, DE, FR, ES)",
    description:
      "Count working days between two dates (weekends and national holidays excluded) for Italy, Germany, France or Spain. " +
      "Use for payment terms, SLAs and shipping estimates.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        countryCode: { type: "string", enum: ["IT", "DE", "FR", "ES"], description: "Country code." },
        from: str("Start date, YYYY-MM-DD."),
        to: str("End date, YYYY-MM-DD."),
      },
      required: ["countryCode", "from", "to"],
    },
    async run(args, env) {
      return withNote("workingDays", await upstream("workingDays", "/workdays", {
        country: args.countryCode, from: args.from, to: args.to,
      }, env));
    },
  },
  {
    name: "find_italian_pa_einvoicing_code",
    title: "Find Codice Univoco Ufficio (FatturaPA)",
    description:
      "Find the Codice Univoco Ufficio (6-character FatturaPA recipient code) and PEC certified email of an Italian " +
      "public administration (municipality, hospital, school, university...) in the official IPA directory, " +
      "searching by name, tax code (codice fiscale/partita IVA), Codice IPA or office code. " +
      "Use before issuing an electronic invoice (FatturaPA) to an Italian public body. " +
      "When several offices match, candidates are ranked and flagged ambiguous: prefer the generic Uff_eFatturaPA office.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        query: str("Entity or office name, e.g. 'Comune di Legnago'. Use this OR one of the code fields."),
        taxCode: str("Codice fiscale / partita IVA of the entity."),
        ipaCode: str("Codice IPA of the entity, e.g. c_e512."),
        officeCode: str("Codice Univoco Ufficio to look up/validate, e.g. UF8XF6."),
        limit: int("Max candidates to return (1-20, default 5)."),
      },
    },
    async run(args, env) {
      if (args.officeCode && !args.query && !args.taxCode && !args.ipaCode) {
        return withNote("ipa", await upstream("ipa",
          `/validate/${encodeURIComponent(String(args.officeCode).trim().toUpperCase())}`, {}, env));
      }
      const query = { limit: Math.min(args.limit ?? 5, 20) };
      if (args.query) query.q = args.query;
      else if (args.taxCode) query.taxCode = args.taxCode;
      else if (args.ipaCode) query.ipaCode = args.ipaCode;
      else if (args.officeCode) query.officeCode = args.officeCode;
      else throw new Error("Provide one of: query, taxCode, ipaCode, officeCode.");
      return withNote("ipa", await upstream("ipa", "/search", query, env));
    },
  },
  {
    name: "find_cheapest_fuel_italy",
    title: "Cheapest fuel stations in Italy (MIMIT)",
    description:
      "Find the cheapest petrol/diesel/LPG/methane/HVO stations in Italy from official MIMIT open data, updated daily " +
      "(prices in force at 08:00 the previous day, not real-time). Search near coordinates or by city/province. " +
      "Use for trip planning, fleet costs and price alerts.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        latitude: num("Latitude for a nearby search, e.g. 45.19. Use with longitude, OR use city/province."),
        longitude: num("Longitude for a nearby search, e.g. 11.31."),
        radiusKm: num("Search radius in km (default 10, max 50)."),
        city: str("City name, e.g. Legnago."),
        province: str("Two-letter province code, e.g. VR."),
        fuel: {
          type: "string",
          enum: ["petrol", "diesel", "lpg", "methane", "hvo", "lng", "premium_diesel", "premium_petrol"],
          description: "Fuel type (default: all).",
        },
        selfServiceOnly: { type: "boolean", description: "Only self-service prices." },
        sortBy: { type: "string", enum: ["price", "distance"], description: "Nearby search ordering (default price)." },
        limit: int("Max stations to return (default 5, max 20)."),
      },
    },
    async run(args, env) {
      const common = {
        fuel: args.fuel,
        self: args.selfServiceOnly === undefined ? undefined : args.selfServiceOnly ? 1 : 0,
        limit: Math.min(args.limit ?? 5, 20),
      };
      if (args.latitude !== undefined && args.longitude !== undefined) {
        return withNote("fuel", await upstream("fuel", "/nearby", {
          lat: args.latitude, lon: args.longitude,
          radius: Math.min(args.radiusKm ?? 10, 50),
          sort: args.sortBy ?? "price", ...common,
        }, env));
      }
      if (args.city || args.province) {
        return withNote("fuel", await upstream("fuel", "/search", {
          city: args.city, province: args.province, ...common,
        }, env));
      }
      throw new Error("Provide latitude+longitude, or city, or province.");
    },
  },
  {
    name: "calculate_late_payment_interest",
    title: "Late-payment interest (interessi di mora)",
    description:
      "Calculate statutory late-payment interest on an Italian/EU commercial invoice under D.Lgs. 231/2002 " +
      "(EU Directive 2011/7/EU): ECB reference rate + 8 points (+12 agri-food), split per half-year, plus the " +
      "EUR 40 fixed recovery sum. Use when a B2B/PA invoice was paid late or is still unpaid past its due date.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        amount: num("Invoice amount in EUR, VAT included."),
        dueDate: str("Due date, YYYY-MM-DD."),
        paidDate: str("Payment date, YYYY-MM-DD (use today if still unpaid)."),
        agriFood: { type: "boolean", description: "Agri-food supply: +12 points instead of +8." },
      },
      required: ["amount", "dueDate", "paidDate"],
    },
    async run(args, env) {
      return withNote("latePayment", await upstream("latePayment", "/calculate", {
        amount: args.amount, dueDate: args.dueDate, paidDate: args.paidDate,
        agriFood: args.agriFood ? "true" : undefined,
      }, env));
    },
  },
  {
    name: "calculate_italian_professional_invoice",
    title: "Italian professional invoice totals (fattura professionista)",
    description:
      "Calculate Italian professional invoice totals (totale fattura professionista): fee (compenso), " +
      "professional fund (cassa previdenziale) or INPS recharge (rivalsa INPS), taxable expenses, VAT (IVA), " +
      "withholding tax (ritenuta d'acconto), stamp duty (bollo EUR 2), split payment and net payable " +
      "(netto a pagare). Provide fee for the forward calculation, OR netPayable (target net) to get the " +
      "requiredFee needed to reach it. Rates are percentages (22 = 22%). Cassa and rivalsa INPS are in the " +
      "VAT base; rivalsa INPS is also in the withholding base, cassa professionale is not. " +
      "Deterministic calculation computed locally by this server. Reference calculation only, not tax advice.",
    // Local deterministic calculation: no external service is reached.
    annotations: { ...READ_ONLY, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        fee: { type: "number", minimum: 0, maximum: 10000000, description: "Professional fee / compenso in EUR. Provide this OR netPayable, not both." },
        netPayable: { type: "number", minimum: 0, maximum: 10000000, description: "Target net payable / netto a pagare in EUR; returns the requiredFee. Provide this OR fee, not both." },
        taxableExpenses: { type: "number", minimum: 0, maximum: 10000000, default: 0, description: "Taxable expenses / spese imponibili in EUR (in VAT and withholding bases)." },
        vatRate: { type: "number", minimum: 0, maximum: 100, default: 22, description: "VAT rate % (0 for forfettario/VAT-exempt; bollo may then apply)." },
        professionalFundRate: { type: "number", minimum: 0, maximum: 20, default: 0, description: "Cassa previdenziale rate % of fee (typically 4). Mutually exclusive with inpsRechargeRate." },
        inpsRechargeRate: { type: "number", minimum: 0, maximum: 20, default: 0, description: "Rivalsa INPS rate % of fee (typically 4, gestione separata). Mutually exclusive with professionalFundRate." },
        withholdingRate: { type: "number", minimum: 0, maximum: 100, default: 20, description: "Ritenuta d'acconto rate % (typically 20)." },
        applyWithholding: { type: "boolean", default: true, description: "Apply ritenuta d'acconto (false e.g. forfettario, split-payment PA)." },
        splitPayment: { type: "boolean", default: false, description: "Split payment: VAT shown but withheld by the client (e.g. PA invoices)." },
        stampDuty: { type: "string", enum: ["auto", "true", "false"], default: "auto", description: "Bollo mode: auto = EUR 2 when vatRate=0 and VAT base > EUR 77.47." },
        chargeStampDutyToClient: { type: "boolean", default: true, description: "Charge the EUR 2 bollo to the client when it applies." },
      },
    },
    async run(args) {
      const hasFee = args.fee !== undefined && args.fee !== null;
      const hasNet = args.netPayable !== undefined && args.netPayable !== null;
      if (hasFee === hasNet) {
        throw new Error("Provide exactly one of: fee (forward calculation) or netPayable (target net, returns requiredFee).");
      }
      const result = hasFee
        ? calculateProfessionalInvoice(args)
        : professionalInvoiceFromNet(args);
      return withNote("professionalInvoice", result);
    },
  },
  {
    name: "check_customer_for_invoicing",
    title: "Customer check for invoicing (VAT + IBAN)",
    description:
      "Combined pre-invoicing customer check: live VIES VAT validation (with company name/address when available) " +
      "and/or SEPA IBAN validation in one call. Use when onboarding a European B2B customer before issuing the first invoice. " +
      "Provide vatCountry+vatNumber, iban, or both.",
    annotations: READ_ONLY,
    inputSchema: {
      type: "object",
      properties: {
        vatCountry: str("Two-letter EU country code of the VAT number, e.g. IT."),
        vatNumber: str("VAT number without country prefix, e.g. 00743110157."),
        iban: str("Customer IBAN to validate, spaces allowed."),
      },
    },
    async run(args, env) {
      const jobs = {};
      if (args.vatNumber) {
        if (!args.vatCountry) throw new Error("vatCountry is required with vatNumber.");
        const cc = String(args.vatCountry).toUpperCase();
        let n = String(args.vatNumber).replace(/[\s.-]/g, "").toUpperCase();
        if (!n.startsWith(cc)) n = cc + n;
        jobs.vat = upstream("vat", "/check", { vat: n }, env);
      }
      if (args.iban) {
        jobs.iban = upstream("iban", "/parse", {
          iban: String(args.iban).replace(/\s/g, "").toUpperCase(),
        }, env);
      }
      if (!Object.keys(jobs).length) throw new Error("Provide vatCountry+vatNumber and/or iban.");
      const settled = await Promise.allSettled(Object.values(jobs));
      const result = {};
      Object.keys(jobs).forEach((k, i) => {
        result[k] = settled[i].status === "fulfilled"
          ? settled[i].value
          : { error: settled[i].reason.message };
      });
      result.summary = {
        vatValid: result.vat ? result.vat.valid ?? null : null,
        ibanValid: result.iban ? result.iban.valid ?? null : null,
      };
      return withNote("euCompliance", result);
    },
  },
];

// ---- rate limiting (best-effort, per isolate) ----
const PER_IP_PER_DAY = 50;
const PER_IP_PER_MINUTE = 10;
const GLOBAL_PER_DAY = 5000;
const buckets = new Map();
let globalDay = "";
let globalCount = 0;

function rateLimit(ip) {
  const now = new Date();
  const day = now.toISOString().slice(0, 10);
  const minute = now.toISOString().slice(0, 16);
  if (globalDay !== day) { globalDay = day; globalCount = 0; buckets.clear(); }
  if (globalCount >= GLOBAL_PER_DAY) {
    return "Daily free quota for this remote MCP server reached. For higher volumes use the APIs on RapidAPI (free Basic plan: 500 requests/month each): " + RAPIDAPI_PROFILE;
  }
  const b = buckets.get(ip) || { day, dayCount: 0, minute, minuteCount: 0 };
  if (b.day !== day) { b.day = day; b.dayCount = 0; }
  if (b.minute !== minute) { b.minute = minute; b.minuteCount = 0; }
  if (b.dayCount >= PER_IP_PER_DAY) {
    return `Free limit reached (${PER_IP_PER_DAY} tool calls/day per IP). For higher volumes use the APIs on RapidAPI (free Basic plan: 500 requests/month each): ${RAPIDAPI_PROFILE}`;
  }
  if (b.minuteCount >= PER_IP_PER_MINUTE) {
    return `Too many calls in a minute (limit ${PER_IP_PER_MINUTE}/minute). Wait a moment and retry.`;
  }
  b.dayCount++; b.minuteCount++; globalCount++;
  buckets.set(ip, b);
  if (buckets.size > 10000) buckets.clear();
  return null;
}

// ---- JSON-RPC / MCP ----
function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}
function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export async function handleRpc(msg, ip, env) {
  const { id, method, params } = msg || {};
  if (typeof method !== "string") return rpcError(id ?? null, -32600, "Invalid request");
  if (method.startsWith("notifications/")) return null;
  switch (method) {
    case "initialize":
      return rpcResult(id, {
        protocolVersion: params?.protocolVersion || PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: "eu-italy-business-mcp-remote", title: "EU & Italy Business Tools", version: VERSION },
        instructions:
          "Ten free read-only EU/Italian business checks: VIES VAT validation, IBAN validation, Italian codice fiscale decoding, " +
          "public holidays and working days (IT/DE/FR/ES), Codice Univoco Ufficio lookup for FatturaPA, cheapest fuel in Italy " +
          "(official MIMIT data), statutory late-payment interest (D.Lgs. 231/2002), Italian professional invoice totals " +
          "(compenso, cassa/rivalsa INPS, IVA, ritenuta, bollo, split payment, netto a pagare), and a combined customer check. " +
          `Free and rate-limited; for higher volumes use the same APIs on RapidAPI: ${RAPIDAPI_PROFILE}`,
      });
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, {
        tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) =>
          ({ name, title, description, inputSchema, annotations })),
      });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${params?.name}`);
      const limited = rateLimit(ip || "unknown");
      if (limited) {
        return rpcResult(id, { isError: true, content: [{ type: "text", text: limited }] });
      }
      try {
        const data = await tool.run(params?.arguments ?? {}, env);
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          structuredContent: data && typeof data === "object" ? data : { result: data },
        });
      } catch (err) {
        return rpcResult(id, { isError: true, content: [{ type: "text", text: err.message }] });
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET,POST,OPTIONS",
  "access-control-allow-headers": "content-type,mcp-session-id,mcp-protocol-version,authorization",
  "access-control-expose-headers": "mcp-session-id",
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...CORS },
  });
}

function page(title, bodyHtml) {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${title} — EU &amp; Italy Business Tools</title>` +
    `<style>body{font-family:system-ui,sans-serif;max-width:44rem;margin:2rem auto;padding:0 1rem;line-height:1.55;color:#1a1a1a}` +
    `code{background:#f0f0f0;padding:.1em .3em;border-radius:.25em}li{margin:.3em 0}</style></head>` +
    `<body>${bodyHtml}</body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8", ...CORS } }
  );
}

const TOOL_LIST_HTML = TOOLS.map((t) => `<li><strong>${t.title}</strong> (<code>${t.name}</code>)</li>`).join("");

const PAGES = {
  "/": () => page("Remote MCP server", `
    <h1>EU &amp; Italy Business Tools — remote MCP server</h1>
    <p>Free, no-login MCP server (Streamable HTTP) by Luca Bianchini with ten read-only
    European/Italian business checks for AI agents:</p>
    <ul>${TOOL_LIST_HTML}</ul>
    <p>MCP endpoint: <code>POST /mcp</code> on this domain. Add it as a remote/connector
    MCP server in ChatGPT, Claude, Cursor or any MCP client — no account or API key needed.
    Fair-use limits apply (${PER_IP_PER_DAY} tool calls/day per IP).</p>
    <p>For higher volumes, the same checks are available as REST APIs on RapidAPI
    (free Basic plan: 500 requests/month each):
    <a href="${RAPIDAPI_PROFILE}">rapidapi.com/bianchiniluka</a>.
    A local version is on npm: <code>npx -y eu-italy-business-mcp</code>.</p>
    <p><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/support">Support</a></p>`),
  "/privacy": () => page("Privacy", `
    <h1>Privacy policy</h1>
    <p><em>Last updated: 26 December 2026. Operator: Luca Bianchini, Italy.
    Contact: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</em></p>
    <p>This is a free remote MCP server with no accounts and no login. We do not ask for,
    collect or store personal data, and we do not use cookies, analytics or advertising.</p>
    <h2>What passes through the server</h2>
    <p>Tool arguments you send (for example a VAT number, an IBAN, a codice fiscale, a city
    name or invoice dates/amounts) are forwarded to the corresponding lookup service to
    produce the answer: the official EU VIES system for VAT numbers, the official Italian
    IPA directory for public-administration codes, and official MIMIT open data for fuel
    prices. The professional-invoice totals calculation runs locally inside this
    server and is not forwarded anywhere. Arguments are processed in memory to answer
    the request and are not stored in a database by this server.</p>
    <h2>Technical logs and rate limiting</h2>
    <p>Like any web service, the hosting provider (Cloudflare) processes IP addresses and
    request metadata to deliver responses and protect the service. This server keeps
    short-lived in-memory counters per IP address solely to enforce fair-use rate limits;
    they reset daily and are not used for profiling.</p>
    <h2>Your choices</h2>
    <p>Do not send data you are not entitled to process. Because nothing is stored, there is
    no account data to export or delete; for any privacy question write to
    <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>`),
  "/terms": () => page("Terms", `
    <h1>Terms of use</h1>
    <p><em>Last updated: 26 December 2026. Operator: Luca Bianchini, Italy.
    Contact: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</em></p>
    <p>This remote MCP server is provided free of charge, as-is, without warranties of any
    kind. It offers read-only lookups and calculations based on official sources (EU VIES,
    Italian IPA directory, MIMIT fuel-price open data) and on Italian/EU law
    (D.Lgs. 231/2002 for late-payment interest).</p>
    <ul>
      <li><strong>Fair use:</strong> ${PER_IP_PER_DAY} tool calls per day per IP address,
      ${PER_IP_PER_MINUTE} per minute, and a global daily cap. Limits may change to keep the
      free service available. For higher volumes use the APIs on
      <a href="${RAPIDAPI_PROFILE}">RapidAPI</a>.</li>
      <li><strong>Accuracy:</strong> results depend on third-party official sources and may be
      delayed or unavailable (fuel prices, for example, are the previous day's 08:00 prices,
      not real-time). Verify critical data before invoicing, paying or filing.</li>
      <li><strong>No professional advice:</strong> late-payment interest, professional-invoice
      totals and tax-code outputs are calculations, not legal or tax advice.</li>
      <li><strong>Acceptable use:</strong> no scraping at scale, no attempts to bypass rate
      limits, no unlawful use. Access may be restricted to protect the service.</li>
      <li><strong>Availability:</strong> best effort only; the service may pause when free
      hosting quotas are reached.</li>
    </ul>`),
  "/support": () => page("Support", `
    <h1>Support</h1>
    <p>Questions, bug reports or data corrections:
    <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> (English or Italian).</p>
    <p>Please include the tool name, the arguments you sent (without sensitive data you
    should not share) and the response you received.</p>
    <p>REST APIs with higher quotas: <a href="${RAPIDAPI_PROFILE}">rapidapi.com/bianchiniluka</a>.
    Local MCP server: <code>npx -y eu-italy-business-mcp</code>.</p>
    <p><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a></p>`),
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    if (path === "/health") {
      return json({ status: "ok", service: "eu-italy-business-mcp-remote", version: VERSION, tools: TOOLS.length });
    }
    if (path === "/.well-known/openai-apps-challenge") {
      // Domain-ownership token for OpenAI submission; set as Worker var/secret
      // OPENAI_CHALLENGE_TOKEN when OpenAI issues it.
      if (env && env.OPENAI_CHALLENGE_TOKEN) {
        return new Response(env.OPENAI_CHALLENGE_TOKEN, { headers: { "content-type": "text/plain" } });
      }
      return new Response("not configured", { status: 404 });
    }
    if (PAGES[path] && request.method === "GET") return PAGES[path]();

    if (path === "/mcp") {
      if (request.method === "GET") {
        // Stateless server: no server-initiated SSE stream.
        return json(rpcError(null, -32000, "This MCP server is stateless: send JSON-RPC via POST /mcp."), 405);
      }
      if (request.method !== "POST") return json(rpcError(null, -32600, "POST only"), 405);
      let msg;
      try { msg = await request.json(); }
      catch { return json(rpcError(null, -32700, "Parse error"), 400); }
      const ip = request.headers.get("cf-connecting-ip") || "unknown";
      if (Array.isArray(msg)) {
        const out = [];
        for (const m of msg) {
          const r = await handleRpc(m, ip, env);
          if (r) out.push(r);
        }
        return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
      }
      const res = await handleRpc(msg, ip, env);
      if (!res) return new Response(null, { status: 202, headers: CORS });
      return json(res);
    }

    return json({ error: "Not found. MCP endpoint: POST /mcp. Pages: /, /privacy, /terms, /support, /health." }, 404);
  },
};
