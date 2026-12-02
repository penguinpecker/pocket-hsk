// Deploy Pocket on HSK testnet and record a short-maturity payment with independently readable receipts.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { Contract, ContractFactory, HDNodeWallet, JsonRpcProvider, Transaction, Wallet,
  formatEther, getBytes, id, parseEther } from "ethers";

const rehearsal = process.argv.includes("--rehearse");
const network = rehearsal ? "rehearsal" : "hsk-133";
const rpc = new JsonRpcProvider(rehearsal ? "http://127.0.0.1:48563" : "https://testnet.hsk.xyz", undefined, { cacheTimeout: -1 });
rpc.pollingInterval = 1200;
const artifacts = JSON.parse(readFileSync("build/contracts.json"));
const source = rehearsal ? id("Pocket rehearsal contacts") : readFileSync(".runtime/.env.hsk-testnet", "utf8").trim().split("=")[1];
const wallet = rehearsal ? await rpc.getSigner(0) : new Wallet(source, rpc);
const owner = await wallet.getAddress();
const contacts = HDNodeWallet.fromSeed(getBytes(source));
const mina = contacts.derivePath("m/0").address, landlord = contacts.derivePath("m/1").address;
const dir = ".runtime/public-proof/" + network;
const out = "test-results/" + network + "-proof.json";
mkdirSync(dir, { recursive: true, mode: 0o700 });
mkdirSync("test-results", { recursive: true });
const bookFile = dir + "/journal.json";
const book = existsSync(bookFile) ? JSON.parse(readFileSync(bookFile)) : { owner, chainId:133, steps:{} };
assert.equal(book.owner, owner);
function save(file, value) {
  writeFileSync(file + ".tmp", JSON.stringify(value, null, 2) + "\n", { mode:0o600 });
  renameSync(file + ".tmp", file);
}
const move = (n) => BigInt(n) * 1000000n;
const chain = async () => assert.equal(await rpc.send("eth_chainId", []), "0x85");
async function action(label, request) {
  await chain();
  let entry = book.steps[label];
  if (!entry) {
    const data = await request();
    const fee = (await rpc.getFeeData()).gasPrice;
    assert.ok(fee && fee <= 10000000000n, "Unexpected gas price. Pausing before signing.");
    const gas = await rpc.estimateGas({ ...data, from:owner });
    const tx = await wallet.populateTransaction({ ...data, nonce: await rpc.getTransactionCount(owner, "pending"),
      chainId:133, type:0, gasPrice:fee, gasLimit:gas * 13n / 10n });
    const raw = await wallet.signTransaction(tx);
    entry = book.steps[label] = { raw, hash:Transaction.from(raw).hash };
    save(bookFile, book);
  }
  let receipt = await rpc.getTransactionReceipt(entry.hash);
  if (!receipt && !(await rpc.getTransaction(entry.hash))) {
    try { await rpc.broadcastTransaction(entry.raw); }
    catch (e) { if (!await rpc.getTransaction(entry.hash)) throw e; }
  }
  receipt ??= await rpc.waitForTransaction(entry.hash, 1, 120000);
  assert.equal(receipt?.status, 1, label + " failed");
  entry.block = receipt.blockNumber;
  save(bookFile, book);
  console.log(label, entry.hash, "block", receipt.blockNumber);
  return receipt;
}
async function deploy(label, name, args) {
  const art = artifacts[name];
  const factory = new ContractFactory(art.abi, art.evm.bytecode.object, wallet);
  const r = await action(label, () => factory.getDeployTransaction(...args));
  assert.ok(r.contractAddress && (await rpc.getCode(r.contractAddress)) !== "0x");
  return new Contract(r.contractAddress, art.abi, wallet);
}
function event(r, contract, name, expected) {
  const logs = r.logs.filter(l => l.address === contract.target)
    .map(l => contract.interface.parseLog(l)).filter(l => l?.name === name);
  assert.equal(logs.length, 1);
  for (const [k,v] of Object.entries(expected)) assert.equal(logs[0].args[k],v,name+"."+k);
}
async function run() {
  await chain();
  let balance = await rpc.getBalance(owner);
  console.log("Deployer", owner, "test HSK", formatEther(balance));
  // This ceiling covers a fresh deployment at the observed gas price. Resumes skip the initial gate.
  if (!Object.keys(book.steps).length && balance < parseEther("0.02")) {
    if (!process.argv.includes("--wait-for-gas")) throw Error("Awaiting 0.02 test HSK for gas.");
    const deadline = Date.now() + 24*3600000;
    while (balance < parseEther("0.02") && Date.now() < deadline) {
      await sleep(30000);
      try { balance = await rpc.getBalance(owner); } catch { /* Retry a transient read before signing. */ }
    }
    if (balance < parseEther("0.02")) throw Error("Funding window expired.");
  }
  const token = await deploy("token","LabUSD",[]);
  const flex = await deploy("flex","LabPosition",[token.target,0,300]);
  // Three minutes exposes real schedule and settlement receipts in a single demonstration.
  const term = await deploy("term","LabPosition",[token.target,180,500]);
  const p = await deploy("pocket","Pocket",[token.target,flex.target,term.target,landlord]);
  assert.equal(await p.owner(),owner);
  await action("mint",() => token.mint.populateTransaction(owner,move(1000)));
  await action("approve",() => token.approve.populateTransaction(p.target,move(1000)));
  if (!book.steps.open) {
    book.billDue = (await rpc.getBlock("latest")).timestamp + 120;
    save(bookFile,book);
  }
  const open = await action("open",() => p.open.populateTransaction(move(1000),move(300),book.billDue,move(200)));
  event(open,p,"Opened",{ deposit:move(1000), reserved:move(300), flexibleDeposit:move(500), termDeposit:move(200) });
  const first = id("Pocket public send " + p.target), next = id("Pocket public schedule " + p.target);
  const sent = await action("send",() => p.send.populateTransaction(first,mina,move(150),0));
  event(sent,p,"Sent",{ id:first,payee:mina,amount:move(150),reserveUsed:0n });
  const queued = await action("schedule",() => p.schedule.populateTransaction(next,mina,move(400)));
  const maturity = Number((await p.payments(next)).due);
  event(queued,p,"Scheduled",{id:next,payee:mina,amount:move(400),due:BigInt(maturity)});
  const atQueue = {blockTag:queued.blockNumber};
  assert.equal(await token.balanceOf(mina,atQueue),move(150));
  assert.equal(await p.reserve(atQueue),move(300));
  assert.equal(await p.scheduledAmount(atQueue),move(400));
  async function until(time) {
    if (rehearsal && (await rpc.getBlock("latest")).timestamp < time) {
      await rpc.send("evm_setNextBlockTimestamp",[time]);
      await rpc.send("evm_mine",[]);
    }
    while ((await rpc.getBlock("latest")).timestamp < time) await sleep(2500);
  }
  await until(book.billDue);
  const bill = await action("payBill",() => p.payBill.populateTransaction());
  event(bill,p,"BillPaid",{payee:landlord,amount:move(300)});
  await until(maturity);
  const paid = await action("execute",() => p.execute.populateTransaction(next));
  event(paid,p,"Sent",{id:next,payee:mina,amount:move(400),reserveUsed:0n});
  const atEnd = {blockTag:paid.blockNumber};
  assert.equal(await token.balanceOf(mina,atEnd),move(550));
  assert.equal(await token.balanceOf(landlord,atEnd),move(300));
  assert.equal(await p.reserve(atEnd),0n);
  assert.equal(await p.scheduledAmount(atEnd),0n);
  assert.equal((await p.payments(next,atEnd)).status,2n);
  const transactions = Object.fromEntries(Object.entries(book.steps).map(([k,v])=>[k,{hash:v.hash,block:v.block}]));
  const proof = { network:rehearsal?"local rehearsal":"public HSK testnet", chainId:133, owner, token:token.target,
    pocket:p.target, flex:flex.target,term:term.target, termSeconds:180, mina, landlord,
    transactions, verifiedAtBlock:paid.blockNumber, balancesLabUSDC:{mina:550,landlord:300},
    blockHash:(await rpc.getBlock(paid.blockNumber)).hash };
  save(out,proof);
  console.log("Verified balances, events, bytecode and receipts:",out);
}
try { await run(); } finally { rpc.destroy(); }
