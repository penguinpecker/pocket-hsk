import { chromium } from "playwright-core";
import { createServer } from "node:http";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { ContractFactory, Contract, id } from "ethers";
import assert from "node:assert/strict";
import { startLab } from "./lab.mjs";
import { makeCheckout } from "../lib/hsp.mjs";

const dir = mkdtempSync(join(tmpdir(), "pocket-browser-wallet-"));
let lab, browser, server, page;
try {
  lab = await startLab(dir, 48553, 133);
  const a = JSON.parse(readFileSync("build/contracts.json"));
  const owner = await lab.rpc.getSigner(0),
    ownerAddress = await owner.getAddress();
  const asset = await new ContractFactory(
    a.AuthorizationHarness.abi,
    a.AuthorizationHarness.evm.bytecode.object,
    owner,
  ).deploy();
  await asset.waitForDeployment();
  await (await asset.mint(ownerAddress, 1000000000)).wait();
  const recipient = lab.contacts.Mina;
  let order, authorization, signature, txHash;
  const fields = [
    ["from", "address"],
    ["to", "address"],
    ["value", "uint256"],
    ["validAfter", "uint256"],
    ["validBefore", "uint256"],
    ["nonce", "bytes32"],
  ].map(([name, type]) => ({ name, type }));
  const checkout = makeCheckout(
    join(dir, "orders.json"),
    async (name, args) => {
      switch (name) {
        case "get_chain_config":
          return {
            networks: [{ name: "hsk-test", chain_id: 133 }],
            tokens: [
              {
                chain_id: 133,
                symbol: "USDC",
                decimals: 6,
                address: asset.target,
                payment_protocol: "eip3009",
              },
            ],
          };
        case "create_order":
          order =
            args.cart_mandate.contents.payment_request.method_data[0].data;
          return {
            flow_id: "fixture-flow",
            payment_request_id: "fixture-request",
          };
        case "get_order":
          return {
            order: {
              method_data: [order],
              payment_request_id: "fixture-request",
            },
          };
        case "prepare_payment": {
          authorization = {
            domain: {
              name: "Pocket Test USD",
              version: "1",
              chainId: 133,
              verifyingContract: asset.target,
            },
            primaryType: "TransferWithAuthorization",
            types: {
              EIP712Domain: [
                ["name", "string"],
                ["version", "string"],
                ["chainId", "uint256"],
                ["verifyingContract", "address"],
              ].map(([name, type]) => ({ name, type })),
              TransferWithAuthorization: fields,
            },
            message: {
              from: ownerAddress,
              to: recipient,
              value: order.amount_raw,
              validAfter: 0,
              validBefore: Math.floor(Date.now() / 1000) + 250,
              nonce: id("browser-nonce"),
            },
          };
          return {
            eip712: authorization,
            payer: ownerAddress,
            pay_to: recipient,
            payment_request_id: "fixture-request",
            token_total_raw: order.amount_raw,
            quote_expires_at: new Date(Date.now() + 180000).toISOString(),
            cart_hash: id("cart"),
            payment_payload: { kind: "fixture" },
            payment_mandate_contents: { flow: "fixture-flow" },
          };
        }
        case "finalize_payment":
          signature = args.signature;
          return { payment_mandate_json: "fixture-mandate" };
        case "submit_payment": {
          const m = authorization.message;
          const tx = await asset.transferWithAuthorization(
            m.from,
            m.to,
            m.value,
            m.validAfter,
            m.validBefore,
            m.nonce,
            signature,
          );
          await tx.wait();
          txHash = tx.hash;
          return {};
        }
        case "query_payment":
          return {
            attribution_verified: true,
            payment: { status: "payment-finalized", tx_signature: txHash },
          };
        default:
          throw Error(name);
      }
    },
  );
  const files = {
    "/wallet-transaction.js": "web/wallet-transaction.js",
    "/testnet": "web/testnet.html",
    "/hsp": "web/hsp.html",
    "/testnet.js": "web/testnet.js",
    "/hsp.js": "web/hsp.js",
    "/allocation.js": "lib/allocation.mjs",
    "/style.css": "web/style.css",
    "/ethers.js": "node_modules/ethers/dist/ethers.umd.min.js",
    "/contracts.json": "build/contracts.json",
  };
  server = createServer(async (req, res) => {
    try {
      if (files[req.url]) {
        const p = files[req.url];
        res.setHeader(
          "content-type",
          p.endsWith("html")
            ? "text/html"
            : p.endsWith(".css")
              ? "text/css"
              : p.endsWith(".json")
                ? "application/json"
                : "text/javascript",
        );
        return res.end(readFileSync(p));
      }
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/state")
        return res.end(JSON.stringify({ session: "fixture" }));
      if (req.url.startsWith("/api/hsp/")) {
        let body = "";
        for await (const part of req) body += part;
        return res.end(
          JSON.stringify(
            await checkout(req.url.split("/").at(-1), JSON.parse(body)),
          ),
        );
      }
      res.statusCode = 404;
      res.end("{}");
    } catch (e) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: e.message }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const fixture = "http://127.0.0.1:" + server.address().port;
  const base = process.env.POCKET_SITE_URL || fixture;
  browser = await chromium.launch({ channel: "chrome", headless: true });
  page = await browser.newPage();
  page.setDefaultTimeout(20000);
  if (process.env.POCKET_SITE_URL) {
    // The deployed UI drives the disposable signer. Only the HSP service uses our fixture.
    await page.route("**/api/**", async route => {
      const req = route.request();
      const result = await fetch(fixture + new URL(req.url()).pathname, {
        method: req.method(), body: req.postData(), headers: { "content-type": "application/json" },
      });
      await route.fulfill({ status: result.status, contentType: "application/json", body: await result.text() });
    });
  }
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.exposeFunction("testWalletRpc", async ({ method, params }) =>
    method === "eth_requestAccounts"
      ? [ownerAddress]
      : lab.rpc.send(method, params || []),
  );
  await page.addInitScript(() => {
    let declineSignature = true;
    window.ethereum = {
      chainId: "0x85",
      request: async (args) => {
        if (args.method === "eth_signTypedData_v4" && declineSignature) {
          declineSignature = false;
          throw Error("Signature declined");
        }
        return window.testWalletRpc(args);
      },
    };
  });
  await page.goto(base + "/testnet");
  await page.locator("#connect").click();
  await page.locator("#desk").waitFor();
  await page.locator("#assetMode").selectOption("qa");
  await page.locator("#token").fill(asset.target);
  await page.locator("#landlord").fill(lab.contacts.Landlord);
  await page.locator("#deploy").click();
  await page.waitForFunction(() =>
    document
      .querySelector("#msg")
      .textContent.startsWith("Deployed on testnet"),
  );
  const address = await page.locator("#pocket").inputValue(),
    p = new Contract(address, a.Pocket.abi, owner);
  await (await asset.mint(await p.term(), 100000000n)).wait();
  await page.locator("#fund").click();
  await page.waitForFunction(() =>
    document.querySelector("#msg").textContent.startsWith("Funded."),
  );
  assert.equal(await p.reserve(), 300000000n);
  await page.locator("#recipient").fill(recipient);
  await page.locator("#payAmount").fill("30");
  await page.locator("#preview").click();
  await page.locator("#pay").click();
  await page.waitForFunction(() =>
    document
      .querySelector("#msg")
      .textContent.startsWith("Testnet transaction"),
  );
  assert.equal(await asset.balanceOf(recipient), 30000000n);
  await page.goto(base + "/hsp");
  await page.locator("#connect").click();
  await page.locator("#order").waitFor();
  await page.locator("[name=merchant]").fill("Pocket browser fixture");
  await page.locator("[name=to]").fill(recipient);
  await page.locator("[name=pocket]").fill(address);
  await page.locator("[name=amount]").fill("150");
  await page.getByRole("button", { name: "Create payment order" }).click();
  await page.getByRole("button", { name: "Prepare HSP quote" }).click();
  await page
    .getByRole("button", { name: "Review & sign exact payment" })
    .click();
  await page.locator("#message").filter({ hasText: "Signature declined" }).waitFor();
  const afterDraw = await asset.balanceOf(ownerAddress);
  assert.equal(await asset.balanceOf(recipient), 30000000n);
  await page.getByRole("button", { name: "Review & sign exact payment" }).click();
  await page.getByRole("button", { name: "Approve submission to HSP" }).waitFor();
  assert.equal(await asset.balanceOf(ownerAddress), afterDraw);
  await page.getByRole("button", { name: "Approve submission to HSP" }).click();
  await page.waitForFunction(() =>
    document.querySelector("#summary").textContent.includes("Stage: submitted"),
  );
  await page.reload();
  await page.getByRole("button", { name: "Check payment status" }).click();
  await page.waitForFunction(() =>
    document
      .querySelector("#summary")
      .textContent.includes("payment-finalized"),
  );
  assert.equal(await asset.balanceOf(recipient), 180000000n);
  assert.equal(await p.reserve(), 300000000n);
  await page.goto(base + "/testnet");
  await page.locator("#connect").click();
  await page.locator("#desk").waitFor();
  assert.equal(await page.locator("#pocket").inputValue(), address);
  await page.locator("#recipient").fill(recipient);
  await page.locator("#payAmount").fill("400");
  await page.locator("#preview").click();
  await page.locator("#queue").click();
  await page.locator("#msg").filter({hasText: "Testnet transaction"}).waitFor();
  assert.equal(await p.scheduledAmount(), 400000000n);
  assert.equal(await asset.balanceOf(recipient), 180000000n);
  await page.locator("#due").click();
  await page.locator("#msg").filter({hasText: "0 due transactions settled"}).waitFor();
  const term = new Contract(await p.term(), a.LabPosition.abi, owner);
  await lab.rpc.send("evm_setNextBlockTimestamp", [Number(await term.readyAt(address)) + 1]);
  await lab.rpc.send("evm_mine", []);
  await page.locator("#due").click();
  await page.locator("#msg").filter({hasText: "2 due transactions settled"}).waitFor();
  assert.equal(await asset.balanceOf(recipient), 580000000n);
  assert.equal(await asset.balanceOf(lab.contacts.Landlord), 300000000n);
  assert.equal(await p.scheduledAmount(), 0n);
  assert.deepEqual(errors, []);
  console.log(
    "Browser wallet verified: deploy → fund → direct send → HSP fixture order → redeem → wallet sign → submit → reload → attributed final receipt → schedule → settle rent and payment.",
  );
} catch (e) {
  if (page)
    console.error(
      "Wallet UI:",
      await page.locator("#msg,#message").first().textContent(),
    );
  throw e;
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  if (lab) {
    const done = once(lab.anvil, "exit");
    lab.anvil.kill("SIGTERM");
    await done;
    lab.rpc.destroy();
  }
  rmSync(dir, { recursive: true, force: true });
}
