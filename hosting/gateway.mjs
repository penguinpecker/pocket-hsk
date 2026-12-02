import { createHash, randomBytes } from "node:crypto";
import { get, put } from "@vercel/blob";
import { checkoutWithStore } from "../lib/hsp.mjs";

const digest = text => createHash("sha256").update(text).digest("hex");
const callCheckout = checkoutWithStore({}, () => {});
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  const step = req.query.step;
  let cookie = req.headers.cookie?.match(/(?:^|;\s*)__Host-pocketQa=([0-9a-f]{64})(?:;|$)/)?.[1];
  if (step === "session" && req.method === "GET") {
    if (!cookie) {
      cookie = randomBytes(32).toString("hex");
      res.setHeader("Set-Cookie", "__Host-pocketQa=" + cookie + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000");
    }
    return res.json({ session: digest(cookie) });
  }
  if (req.method !== "POST" || !cookie || req.headers["x-pocket-session"] !== digest(cookie) ||
      req.headers.origin !== "https://" + req.headers.host || !req.headers["content-type"]?.startsWith("application/json"))
    return res.status(403).json({ error: "Reload this page to renew your checkout session." });
  try {
    if (step === "config") return res.json(await callCheckout(step, {}));
    const body = req.body;
    if (!/^[0-9a-f-]{36}$/i.test(body?.key || "") || !["create","prepare","finalize","submit","query","resume"].includes(step))
      return res.status(400).json({ error: "Invalid checkout request." });
    const path = "orders/" + digest("store:" + cookie) + "/" + body.key + ".json";
    const prior = await get(path, { access: "private", useCache: false });
    let etag = prior?.blob.etag;
    const book = prior ? JSON.parse(await new Response(prior.stream).text()) : {};
    async function save() {
      const result = await put(path, JSON.stringify(book), { access: "private", addRandomSuffix: false,
        contentType: "application/json", ...(etag ? { ifMatch: etag } : { allowOverwrite: false }) });
      etag = result.etag;
    }
    return res.json(await checkoutWithStore(book, save)(step, body));
  } catch (e) {
    const msg = e.message || "Checkout failed.";
    if (msg.startsWith("HSP QA unavailable.")) return res.status(503).json({ error: msg });
    if (/blob|etag|precondition|overwrite/i.test(msg)) return res.status(409).json({ error: "Could not synchronize the order. Reload checkout and retry." });
    return res.status(400).json({ error: msg.slice(0, 240) });
  }
}
