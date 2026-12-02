import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import assert from "node:assert/strict";
import { id } from "ethers";
import { startLab } from "./lab.mjs";
const endpoint = "https://testnet.hsk.xyz";
async function read(method) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }),
    signal: AbortSignal.timeout(15000),
  });
  return (await response.json()).result;
}
assert.equal(await read("eth_chainId"), "0x85");
const block = Number(await read("eth_blockNumber"));
assert.ok(block > 0);
const dir = mkdtempSync(join(tmpdir(), "pocket-hsk-"));
let lab;
try {
  lab = await startLab(dir, 48550, 133, block);
  const mined = await lab.rpc.getBlock(block);
  assert.equal(mined.number, block);
  await (
    await lab.pocket.open(
      1000000000,
      300000000,
      mined.timestamp + 3 * 86400,
      200000000,
    )
  ).wait();
  const tx = await lab.pocket.send(
    id("fork-payment"),
    lab.contacts.Mina,
    150000000,
    0,
  );
  await tx.wait();
  assert.equal(await lab.pocket.reserve(), 300000000n);
  assert.equal(await lab.cash.balanceOf(lab.contacts.Mina), 150000000n);
  console.log(
    JSON.stringify(
      {
        environment: "local fork of HSK testnet; no public broadcast",
        upstreamChainId: 133,
        forkBlock: block,
        upstreamBlockHash: mined.hash,
        localPayment: tx.hash,
        reserveUSDC: 300,
        recipientUSDC: 150,
      },
      null,
      2,
    ),
  );
} finally {
  if (lab) {
    const done = once(lab.anvil, "exit");
    lab.anvil.kill("SIGTERM");
    await done;
    lab.rpc.destroy();
  }
  rmSync(dir, { recursive: true, force: true });
}
