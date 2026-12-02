import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { getAddress, verifyTypedData, TypedDataEncoder, id } from "ethers";
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { amount } from "./policy.mjs";

export const GATEWAY = "https://mcp-qa.hashkeymerchant.com/";
const tools = [
  "get_chain_config",
  "create_order",
  "get_order",
  "prepare_payment",
  "finalize_payment",
  "estimate_fee",
  "submit_payment",
  "query_payment",
];
export function openGateway() {
  let client, schemas;
  async function connect() {
    if (client) return;
    const c = new Client({ name: "pocket-hsk", version: "1.0" });
    const transport = new StreamableHTTPClientTransport(new URL(GATEWAY), {
      fetch: (url, init) =>
        fetch(url, {
          ...init,
          signal: init?.signal
            ? AbortSignal.any([init.signal, AbortSignal.timeout(12000)])
            : AbortSignal.timeout(12000),
        }),
    });
    try {
      await c.connect(transport);
      let cursor;
      const list = [];
      do {
        const page = await c.listTools(cursor ? { cursor } : {});
        list.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      schemas = Object.fromEntries(list.map((t) => [t.name, t.inputSchema]));
      if (tools.some((t) => !schemas[t]))
        throw Error("HSP gateway tool set is incomplete.");
      client = c;
    } catch (e) {
      await transport.close().catch(() => {});
      const code = Number(e.code);
      const detail = code >= 400 && code <= 599 ? "Gateway returned HTTP " + code + "." : "Check gateway access with the organizer.";
      throw Error("HSP QA unavailable. " + detail);
    }
  }
  return async (name, args) => {
    await connect();
    const schema = schemas[name];
    const input = { ...args };
    for (const [k, v] of Object.entries(input)) {
      if (
        schema.properties?.[k]?.type === "string" &&
        typeof v === "object" &&
        v !== null
      )
        input[k] = JSON.stringify(v);
    }
    for (const field of schema.required ?? [])
      if (input[field] === undefined)
        throw Error("Gateway requires unsupported field: " + field);
    const r = await client.callTool({ name, arguments: input });
    if (r.isError)
      throw Error(
        "Gateway rejected " +
          name +
          ": " +
          String(r.content?.[0]?.text || "error").slice(0, 260),
      );
    let value =
      r.structuredContent ??
      JSON.parse(r.content.find((x) => x.type === "text").text);
    if (value?.code !== undefined && ![0, 200, "0", "200"].includes(value.code))
      throw Error("HSP " + name + " returned " + value.code);
    return value?.data ?? value;
  };
}
export function tokens(config) {
  const out = [];
  for (const net of config.networks ?? config.chains ?? []) {
    const chainId = Number(net.chain_id);
    if (![11155111, 133].includes(chainId)) continue;
    for (const t of net.tokens ??
      (config.tokens ?? []).filter((t) => Number(t.chain_id) === chainId)) {
      if (
        t.payment_protocol !== "eip3009" ||
        Number(t.decimals) !== 6 ||
        String(t.symbol ?? t.coin).toUpperCase() !== "USDC"
      )
        continue;
      out.push({
        chainId,
        network: net.network ?? net.name,
        symbol: t.symbol ?? t.coin,
        token: getAddress(t.address),
        decimals: 6,
      });
    }
  }
  return out;
}
const fields = [
  "from:address",
  "to:address",
  "value:uint256",
  "validAfter:uint256",
  "validBefore:uint256",
  "nonce:bytes32",
];
export function validateQuote(o, q, time = Date.now()) {
  const typed = q.eip712,
    m = typed?.message,
    d = typed?.domain;
  if (
    !m ||
    q.payment_request_id !== o.payment_request_id ||
    getAddress(q.payer) !== o.payer ||
    getAddress(q.pay_to) !== o.to ||
    typed.primaryType !== "TransferWithAuthorization" ||
    Number(d.chainId) !== o.chainId ||
    getAddress(d.verifyingContract) !== o.token ||
    getAddress(m.from) !== o.payer ||
    getAddress(m.to) !== o.to ||
    BigInt(m.value) !== BigInt(o.raw) ||
    BigInt(q.token_total_raw) !== BigInt(o.raw)
  )
    throw Error("Gateway quote conflicts with the payment terms.");
  if (
    (typed.types?.TransferWithAuthorization ?? [])
      .map((f) => f.name + ":" + f.type)
      .join() !== fields.join() ||
    !/^0x[0-9a-f]{64}$/i.test(m.nonce) ||
    !Number.isFinite(Date.parse(q.quote_expires_at)) ||
    Date.parse(q.quote_expires_at) <= time ||
    BigInt(m.validBefore) <= BigInt(Math.floor(time / 1000)) ||
    BigInt(m.validAfter) > BigInt(Math.floor(time / 1000))
  )
    throw Error("Invalid or expired authorization.");
  const { EIP712Domain, ...types } = typed.types;
  if (Object.keys(types).length !== 1) throw Error("Unexpected typed data.");
  TypedDataEncoder.hash(d, types, m);
  if (!q.payment_payload || !q.payment_mandate_contents || !q.cart_hash)
    throw Error("Incomplete HSP mandate.");
  return typed;
}
export function makeCheckout(file, call = openGateway()) {
  let book = existsSync(file) ? JSON.parse(readFileSync(file)) : {};
  const save = () => {
    writeFileSync(file + ".tmp", JSON.stringify(book), { mode: 0o600 });
    renameSync(file + ".tmp", file);
  };
  return checkoutWithStore(book, save, call);
}
export function checkoutWithStore(book, save, call = openGateway()) {
  const view = (o) => ({
    key: o.key,
    stage: o.stage,
    to: o.to,
    payer: o.payer,
    merchant: o.merchant,
    raw: o.raw,
    chainId: o.chainId,
    token: o.token,
    flow_id: o.flow_id,
    payment_request_id: o.payment_request_id,
    pocket: o.pocket,
    drawId: id("pocket-hsp:" + o.key),
    status: o.status,
    tx: o.tx,
    attributed: o.attributed,
    expires: o.quote?.quote_expires_at,
    typed: o.stage === "prepared" ? o.quote?.eip712 : undefined,
  });
  async function handle(action, b) {
    if (action === "config") return tokens(await call("get_chain_config", {}));
    if (action === "create") {
      if (!/^[0-9a-f-]{36}$/i.test(b.key)) throw Error("Invalid checkout key.");
      if (book[b.key]) return view(book[b.key]);
      const merchant = String(b.merchant || "").trim(),
        raw = amount(b.amount).toString(),
        payer = getAddress(b.payer),
        to = getAddress(b.to),
        pocket = getAddress(b.pocket);
      if (
        !merchant ||
        merchant.length > 70 ||
        to === payer ||
        BigInt(to) === 0n ||
        BigInt(pocket) === 0n
      )
        throw Error("Check merchant, payer and recipient.");
      const config = tokens(await call("get_chain_config", {})),
        chain = config.find(
          (c) =>
            c.chainId === Number(b.chainId) && c.token === getAddress(b.token),
        );
      if (!chain) throw Error("Unsupported QA configuration.");
      const o = {
        key: b.key,
        merchant,
        raw,
        payer,
        to,
        pocket,
        ...chain,
        stage: "creating",
      };
      book[b.key] = o;
      await save();
      const price = { currency: "USD", value: b.amount };
      const cart = {
        contents: {
          id: b.key,
          cart_expiry: new Date(Date.now() + 900000).toISOString(),
          payment_request: {
            method_data: [
              {
                supported_methods: "https://www.x402.org/",
                data: {
                  x402Version: 2,
                  network: chain.network,
                  chain_id: chain.chainId,
                  contract_address: chain.token,
                  coin: chain.symbol,
                  pay_to: to,
                  amount_raw: raw,
                },
              },
            ],
            details: {
              id: b.key,
              display_items: [{ label: "Pocket payment", amount: price }],
              total: { label: "Total", amount: price },
            },
          },
        },
      };
      const result = await call("create_order", {
        merchant_name: merchant,
        pay_to: to,
        cart_mandate: cart,
      });
      if (!result.flow_id || !result.payment_request_id)
        throw Error("Gateway omitted recovery identifiers.");
      Object.assign(o, {
        flow_id: result.flow_id,
        payment_request_id: result.payment_request_id,
        stage: "ordered",
      });
      await save();
      return view(o);
    }
    const o = book[b.key];
    if (!o) throw Error("Unknown checkout.");
    if (action === "resume") return view(o);
    if (action === "prepare") {
      if (!["ordered", "prepared", "signed"].includes(o.stage))
        throw Error("Checkout cannot be prepared in this state.");
      const lookup = await call("get_order", { flow_id: o.flow_id });
      const order = lookup.order ?? lookup;
      const m = order.method_data?.length === 1 && order.method_data[0];
      if (
        !m ||
        getAddress(m.pay_to) !== o.to ||
        Number(m.chain_id) !== o.chainId ||
        getAddress(m.contract_address) !== o.token ||
        BigInt(m.amount_raw) !== BigInt(o.raw) ||
        order.payment_request_id !== o.payment_request_id
      )
        throw Error("Fetched HSP order does not match the approved terms.");
      const q = await call("prepare_payment", {
        flow_id: o.flow_id,
        payer: o.payer,
        protocol: "eip3009",
      });
      validateQuote(o, q);
      o.quote = q;
      delete o.mandate;
      o.stage = "prepared";
      await save();
      return view(o);
    }
    if (action === "finalize") {
      if (o.stage !== "prepared") throw Error("Prepare a quote first.");
      const t = validateQuote(o, o.quote);
      const { EIP712Domain, ...types } = t.types;
      if (verifyTypedData(t.domain, types, t.message, b.signature) !== o.payer)
        throw Error("Payer signature mismatch.");
      const { payment_payload, payment_mandate_contents, cart_hash } = o.quote;
      const result = await call("finalize_payment", {
        signature: b.signature,
        payment_payload,
        payment_mandate_contents,
        cart_hash,
      });
      if (!result.payment_mandate_json) throw Error("Missing signed mandate.");
      o.mandate = result.payment_mandate_json;
      o.stage = "signed";
      await save();
      return view(o);
    }
    if (action === "submit") {
      if (o.stage !== "signed")
        throw Error(
          "Submission already attempted or missing signature. Query the existing order.",
        );
      validateQuote(o, o.quote);
      o.stage = "submitted";
      await save();
      await call("submit_payment", { payment_mandate_json: o.mandate });
      return view(o);
    }
    if (action === "query") {
      const r = await call("query_payment", {
        flow_id: o.flow_id,
        payment_request_id: o.payment_request_id,
        expected_merchant_name: o.merchant,
      });
      if (
        (r.flow_id && r.flow_id !== o.flow_id) ||
        (r.payment_request_id && r.payment_request_id !== o.payment_request_id)
      )
        throw Error("Status belongs to a different HSP order.");
      o.attributed = r.attribution_verified === true;
      o.status = r.payment?.status ?? r.status;
      o.tx = r.payment?.tx_signature ?? null;
      if (
        ["payment-safe", "payment-finalized"].includes(o.status) &&
        o.attributed &&
        o.tx
      )
        o.stage = "confirmed";
      if (o.status === "payment-failed") o.stage = "failed";
      await save();
      return view(o);
    }
    throw Error("Unknown HSP action.");
  }
  return handle;
}
