// Read-only verification. Replays no transactions and needs no wallet.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { Interface, JsonRpcProvider, Contract, id } from "ethers";
const proof = JSON.parse(readFileSync("demo/onchain-proof.json"));
const explorer = "https://testnet-explorer.hskchain.net";
const rpc = new JsonRpcProvider("https://testnet.hsk.xyz");
const art = JSON.parse(readFileSync("build/contracts.json"));
const abi = new Interface(art.Pocket.abi);
const wallet = new Contract(proof.pocket, abi, rpc);
const token = new Contract(proof.token, art.LabUSD.abi, rpc);
const units = n => BigInt(n) * 1000000n;
try {
  assert.equal((await rpc.getNetwork()).chainId,133n);
  assert.equal(proof.chainId,133);
  assert.equal((await rpc.getBlock(proof.verifiedAtBlock)).hash,proof.blockHash);
  const first = id("Pocket public send " + proof.pocket);
  const second = id("Pocket public schedule " + proof.pocket);
  const expected = {
    open:["Opened", [units(1000),units(300),units(500),units(200)]],
    send:["Sent",[first,proof.mina,units(150),0n]],
    schedule:["Scheduled",[second,proof.mina,units(400)]],
    payBill:["BillPaid",[proof.landlord,units(300)]],
    execute:["Sent",[second,proof.mina,units(400),0n]],
  };
  for (const [step,{hash,block}] of Object.entries(proof.transactions)) {
    const r = await rpc.getTransactionReceipt(hash);
    assert.equal(r.status,1);
    assert.equal(r.blockNumber,block);
    assert.equal(r.from,proof.owner);
    const response = await fetch(explorer + "/api/v2/transactions/" + hash, {signal:AbortSignal.timeout(15000)});
    assert.equal(response.status,200);
    const indexed = await response.json();
    assert.equal(indexed.status,"ok");
    assert.equal(indexed.hash,hash);
    assert.equal(indexed.block_number,block);
    if (step === "pocket") assert.equal(r.contractAddress,proof.pocket);
    if (expected[step]) {
      assert.equal(r.to,proof.pocket);
      const [name,values] = expected[step];
      const logs = r.logs.filter(l => l.address === proof.pocket).map(l => abi.parseLog(l)).filter(l => l?.name === name);
      assert.equal(logs.length,1);
      assert.deepEqual(Array.from(logs[0].args).slice(0,values.length),values);
    }
    console.log(step, block, hash);
  }
  const atQueue = {blockTag:proof.transactions.schedule.block}, atEnd = {blockTag:proof.verifiedAtBlock};
  assert.equal(await wallet.scheduledAmount(atQueue),units(400));
  assert.equal(await wallet.reserve(atQueue),units(300));
  assert.equal(await token.balanceOf(proof.mina,atQueue),units(150));
  assert.equal(await token.balanceOf(proof.mina,atEnd),units(550));
  assert.equal(await token.balanceOf(proof.landlord,atEnd),units(300));
  assert.equal(await wallet.scheduledAmount(atEnd),0n);
  assert.equal((await wallet.payments(second,atEnd)).status,2n);
  assert.equal(await wallet.reserve(atEnd),0n);
  console.log("HSK public RPC and explorer agree on all receipts. Events and historical balances verified.");
} finally { rpc.destroy(); }
