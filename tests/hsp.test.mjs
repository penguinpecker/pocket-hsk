import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { Wallet, ContractFactory, id } from "ethers";
import { makeCheckout, validateQuote, tokens } from "../lib/hsp.mjs";
import { startLab } from "../scripts/lab.mjs";
const types = {
  TransferWithAuthorization: [
    "from:address",
    "to:address",
    "value:uint256",
    "validAfter:uint256",
    "validBefore:uint256",
    "nonce:bytes32",
  ].map((s) => {
    const [name, type] = s.split(":");
    return { name, type };
  }),
};
const payer = Wallet.createRandom(),
  to = Wallet.createRandom().address,
  token = Wallet.createRandom().address;
function fixture(o) {
  return {
    payment_request_id: o.payment_request_id,
    quote_expires_at: new Date(Date.now() + 240000).toISOString(),
    payer: o.payer,
    pay_to: o.to,
    token_total_raw: o.raw,
    payment_payload: { payload: {} },
    payment_mandate_contents: { cart: "stable" },
    cart_hash: id("cart"),
    eip712: {
      primaryType: "TransferWithAuthorization",
      types,
      domain: {
        chainId: o.chainId,
        verifyingContract: o.token,
        name: "Pocket Test USD",
        version: "1",
      },
      message: {
        from: o.payer,
        to: o.to,
        value: o.raw,
        validAfter: 0,
        validBefore: Math.floor(Date.now() / 1000) + 240,
        nonce: id(o.payment_request_id),
      },
    },
  };
}
test("QA token discovery excludes non-USDC, unrecognized networks and unsupported signature protocols", () => {
  const c = {
    networks: [
      { chain_id: 133, name: "hsk-test" },
      { chain_id: 1, name: "mainnet" },
    ],
    tokens: [
      {
        chain_id: 133,
        address: token,
        decimals: 6,
        symbol: "USDC",
        payment_protocol: "eip3009",
      },
      {
        chain_id: 1,
        address: token,
        decimals: 6,
        symbol: "USDC",
        payment_protocol: "eip3009",
      },
    ],
  };
  assert.equal(tokens(c).length, 1);
  c.tokens[0].payment_protocol = "permit2";
  assert.equal(tokens(c).length, 0);
});
test("authorization is pinned to recipient, amount, token, chain, payer, expiry and exact type layout", () => {
  const o = {
      payer: payer.address,
      to,
      raw: "10000",
      token,
      chainId: 133,
      payment_request_id: "abc",
    },
    good = fixture(o);
  validateQuote(o, good);
  for (const edit of [
    (q) => (q.eip712.message.to = payer.address),
    (q) => (q.eip712.message.value = "10001"),
    (q) => (q.eip712.domain.chainId = 1),
    (q) => (q.eip712.domain.verifyingContract = to),
    (q) => (q.eip712.message.from = to),
    (q) => (q.quote_expires_at = new Date(0).toISOString()),
    (q) => q.eip712.types.TransferWithAuthorization.pop(),
    (q) => (q.payment_request_id = "other"),
    (q) => (q.eip712.message.validBefore = 0),
  ]) {
    const q = structuredClone(good);
    edit(q);
    assert.throws(() => validateQuote(o, q));
  }
});
test("funded Pocket → signed gateway fixture → recipient ERC20 balance, with recoverable uncertain submission", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pocket-qa-"));
  const lab = await startLab(dir, 48549, 133);
  const file = join(dir, "journal.json");
  try {
    const provider = lab.rpc;
    const signer = await provider.getSigner(0);
    const a = JSON.parse(readFileSync("build/contracts.json"));
    async function deploy(name, args) {
      const f = new ContractFactory(
        a[name].abi,
        a[name].evm.bytecode.object,
        signer,
      );
      const c = await f.deploy(...args);
      await c.waitForDeployment();
      return c;
    }
    const asset = await deploy("AuthorizationHarness", []),
      flex = await deploy("LabPosition", [asset.target, 0, 300]),
      term = await deploy("LabPosition", [asset.target, 604800, 500]),
      p = await deploy("Pocket", [
        asset.target,
        flex.target,
        term.target,
        lab.contacts.Landlord,
      ]);
    const raw = "150000000",
      payer = lab.owner,
      to = lab.contacts.Mina,
      chainId = 133,
      token = asset.target,
      merchant = "Pocket fixture";
    await (await asset.mint(payer, 1000000000)).wait();
    await (await asset.approve(p.target, 1000000000)).wait();
    await (
      await p.open(
        1000000000,
        300000000,
        Math.floor(Date.now() / 1000) + 86400,
        200000000,
      )
    ).wait();
    let q,
      sig,
      txHash,
      submits = 0;
    const o = {
      payer,
      to,
      raw,
      token,
      chainId,
      payment_request_id: "request-1",
    };
    async function fake(name, args) {
      switch (name) {
        case "get_chain_config":
          return {
            networks: [{ chain_id: 133, name: "hsk-test" }],
            tokens: [
              {
                chain_id: 133,
                address: token,
                decimals: 6,
                symbol: "USDC",
                payment_protocol: "eip3009",
              },
            ],
          };
        case "create_order":
          assert.equal(
            args.cart_mandate.contents.payment_request.details.total.amount
              .value,
            "150",
          );
          return {
            flow_id: "flow-1",
            payment_request_id: o.payment_request_id,
          };
        case "get_order":
          return {
            order: {
              payment_request_id: o.payment_request_id,
              method_data: [
                {
                  pay_to: to,
                  chain_id: 133,
                  contract_address: token,
                  amount_raw: raw,
                },
              ],
            },
          };
        case "prepare_payment":
          q = fixture(o);
          return q;
        case "finalize_payment":
          assert.deepEqual(args.payment_payload, q.payment_payload);
          assert.deepEqual(
            args.payment_mandate_contents,
            q.payment_mandate_contents,
          );
          assert.equal(args.cart_hash, q.cart_hash);
          sig = args.signature;
          return { payment_mandate_json: "fixture-mandate" };
        case "submit_payment":
          submits++;
          assert.deepEqual(args, { payment_mandate_json: "fixture-mandate" });
          const m = q.eip712.message;
          const tx = await asset.transferWithAuthorization(
            payer,
            to,
            raw,
            m.validAfter,
            m.validBefore,
            m.nonce,
            sig,
          );
          await tx.wait();
          txHash = tx.hash;
          throw Error("simulated connection loss after broadcast");
        case "query_payment":
          assert.equal(args.expected_merchant_name, merchant);
          return {
            attribution_verified: true,
            payment: { status: "payment-finalized", tx_signature: txHash },
          };
        default:
          throw Error(name);
      }
    }
    const run = makeCheckout(file, fake),
      key = randomUUID();
    let out = await run("create", {
      key,
      merchant,
      to,
      payer,
      pocket: p.target,
      amount: "150",
      chainId,
      token,
    });
    assert.equal(out.stage, "ordered");
    out = await run("prepare", { key });
    await (await p.send(out.drawId, payer, raw, 0)).wait();
    assert.equal(await p.reserve(), 300000000n);
    const bad = await Wallet.createRandom().signTypedData(
      q.eip712.domain,
      types,
      q.eip712.message,
    );
    await assert.rejects(run("finalize", { key, signature: bad }));
    const signature = await signer.signTypedData(
      q.eip712.domain,
      types,
      q.eip712.message,
    );
    await run("finalize", { key, signature });
    await assert.rejects(run("submit", { key }), /connection loss/);
    const resume = makeCheckout(file, fake);
    await assert.rejects(resume("submit", { key }), /already attempted/);
    out = await resume("query", { key });
    assert.equal(out.stage, "confirmed");
    assert.equal(out.attributed, true);
    assert.equal(out.tx, txHash);
    assert.equal(submits, 1);
    assert.equal(await asset.balanceOf(to), BigInt(raw));
    assert.equal(await asset.balanceOf(payer), 0n);
  } finally {
    const done = once(lab.anvil, "exit");
    lab.anvil.kill("SIGTERM");
    await done;
    lab.rpc.destroy();
    rmSync(dir, { recursive: true, force: true });
  }
});
