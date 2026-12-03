import { createDesk } from "../lib/desk.mjs";
import { createServer } from "node:http";
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { randomBytes } from "node:crypto";
import { interpret } from "../lib/interpreter.mjs";
import { makeCheckout } from "../lib/hsp.mjs";
import { startLab } from "./lab.mjs";

const port = Number(process.env.PORT || 4817),
  dir = resolve(process.env.POCKET_DATA || ".runtime/desk-v1");
const lab = await startLab(dir, Number(process.env.POCKET_RPC_PORT || 48545));
const { rpc, pocket, cash, contacts, addrs } = lab;
const checkout = makeCheckout(join(dir, "hsp-orders.json"));
const session = randomBytes(32).toString("hex");
const file = join(dir, "receipts.json");
const receipts = existsSync(file) ? JSON.parse(readFileSync(file)) : {};
const proofFile = join(dir, "proofs.json");
const proofs = existsSync(proofFile) ? JSON.parse(readFileSync(proofFile)) : {};
const stringify = (x) =>
  JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));
const now = async () => Number((await rpc.getBlock("latest")).timestamp);
let queue = Promise.resolve();
function serial(job) {
  const done = queue.then(job);
  queue = done.catch(() => {});
  return done;
}
async function record(tx, key) {
  const receipt = await (await tx).wait();
  proofs[receipt.hash] = {
    hash: receipt.hash,
    block: receipt.blockNumber,
    status: receipt.status,
    from: receipt.from,
    to: receipt.to,
    chainId: 31337,
  };
  writeFileSync(proofFile + ".tmp", JSON.stringify(proofs));
  renameSync(proofFile + ".tmp", proofFile);
  receipts[key] = receipt.hash;
  writeFileSync(file + ".tmp", JSON.stringify(receipts));
  renameSync(file + ".tmp", file);
  return receipt.hash;
}
const { state, change, settleDue } = createDesk({ lab, now, record, receipts, interpret, checkout });
const assets = {
  "/wallet-transaction.js": ["web/wallet-transaction.js", "text/javascript"],
  "/onchain": ["web/onchain.html", "text/html"],
  "/onchain.js": ["web/onchain.js", "text/javascript"],
  "/onchain-proof.json": ["demo/onchain-proof.json", "application/json"],
  "/desk-api.js": ["web/desk-api.js", "text/javascript"],
  "/allocation.js": ["lib/allocation.mjs", "text/javascript"],
  "/testnet": ["web/testnet.html", "text/html"],
  "/testnet.js": ["web/testnet.js", "text/javascript"],
  "/contracts.json": ["build/contracts.json", "application/json"],
  "/hsp": ["web/hsp.html", "text/html"],
  "/hsp.js": ["web/hsp.js", "text/javascript"],
  "/ethers.js": [
    "node_modules/ethers/dist/ethers.umd.min.js",
    "text/javascript",
  ],
  "/": ["web/index.html", "text/html"],
  "/style.css": ["web/style.css", "text/css"],
  "/app.js": ["web/app.js", "text/javascript"],
};
const server = createServer(async (req, res) => {
  const reply = (code, value) => {
    res.writeHead(code, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    res.end(stringify(value));
  };
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    if (!["127.0.0.1:" + port, "localhost:" + port].includes(req.headers.host))
      return reply(403, { error: "Local requests only." });
    if (req.method === "GET" && assets[url.pathname]) {
      const [file, type] = assets[url.pathname];
      res.writeHead(200, {
        "content-type": type + "; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy":
          "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      });
      return res.end(readFileSync(file));
    }
    if (req.method === "GET" && url.pathname === "/api/state")
      return reply(200, { ...(await serial(state)), session });
    if (req.method === "GET" && url.pathname === "/api/receipt") {
      const tx = url.searchParams.get("tx");
      if (!/^0x[0-9a-f]{64}$/.test(tx)) throw Error("Invalid receipt.");
      if (proofs[tx]) return reply(200, proofs[tx]);
      const v = await rpc.getTransactionReceipt(tx);
      return reply(
        v ? 200 : 404,
        v
          ? {
              hash: v.hash,
              block: v.blockNumber,
              status: v.status,
              from: v.from,
              to: v.to,
              chainId: 31337,
            }
          : { error: "Receipt unavailable in this node snapshot." },
      );
    }
    if (req.method !== "POST" || !url.pathname.startsWith("/api/"))
      return reply(404, { error: "Unknown route." });
    if (
      req.headers.origin &&
      req.headers.origin !== "http://" + req.headers.host
    )
      return reply(403, { error: "Cross-origin request." });
    if (
      req.headers["x-pocket-session"] !== session ||
      !req.headers["content-type"]?.startsWith("application/json")
    )
      return reply(403, { error: "Reload the wallet to renew your session." });
    let body = "";
    for await (const part of req) {
      body += part;
      if (body.length > 4096) throw Error("Request too large.");
    }
    return reply(
      200,
      await serial(() => change(url.pathname, JSON.parse(body))),
    );
  } catch (e) {
    reply(400, { error: e.reason || e.shortMessage || e.message });
  }
});
const interval = setInterval(
  () =>
    serial(async () => {
      if (await pocket.opened()) {
        await rpc.send("evm_mine", []);
        await settleDue();
      }
    }).catch((e) =>
      console.error("Settlement keeper:", e.shortMessage || e.message),
    ),
  10000,
);
server.on("error", (err) => {
  console.error(err.message);
  lab.anvil.kill();
  process.exitCode = 1;
  clearInterval(interval);
});
server.listen(port, "127.0.0.1", () =>
  console.log("Pocket is ready at http://127.0.0.1:" + port),
);
async function stop() {
  clearInterval(interval);
  server.close();
  await queue;
  rpc.destroy();
  lab.anvil.kill("SIGTERM");
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
