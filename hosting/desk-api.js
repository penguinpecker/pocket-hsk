import { createVM, runTx } from "@ethereumjs/vm";
import { createBlock } from "@ethereumjs/block";
import { Mainnet, createCustomCommon, Hardfork } from "@ethereumjs/common";
import { createLegacyTx } from "@ethereumjs/tx";
import { createAccount, createAddressFromString, createAddressFromPrivateKey } from "@ethereumjs/util";
import { Interface, getBytes, hexlify, getAddress, id, concat } from "ethers";
import artifacts from "../build/contracts.json";
import { createDesk } from "../lib/desk.mjs";
import { command } from "../lib/commands.mjs";
import { UNIT } from "../lib/policy.mjs";

const slot = "pocket.evm.v1";
const common = createCustomCommon({ chainId: 31337 }, Mainnet, { hardfork: Hardfork.Shanghai });
const json = value => JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v);
const wallTime = () => Math.floor(Date.now() / 1000);
let desk, book, saved;

async function restore() {
  const stored = localStorage.getItem(slot);
  if (desk && saved === stored) return;
  const fresh = !stored;
  book = fresh ? { seed: crypto.randomUUID(), offset: 0, entries: [], receipts: {}, proofs: {}, addrs: {} } : JSON.parse(stored);
  const vm = await createVM({ common });
  // Only this browser VM accepts this disposable signer. It never connects to a public RPC.
  const key = getBytes(id("pocket-demo:" + book.seed));
  const sender = createAddressFromPrivateKey(key);
  const owner = getAddress(sender.toString());
  await vm.stateManager.putAccount(sender, createAccount({ balance: 10n ** 27n }));
  const now = () => wallTime() + book.offset;
  let height = 0;
  const block = (height, time) => createBlock({ header: {
    number: BigInt(height), timestamp: BigInt(time), gasLimit: 30000000n, baseFeePerGas: 1n,
  } }, { common });
  async function transact(to, data, time = now(), replay = false) {
    const tx = createLegacyTx({ nonce: BigInt(height), gasPrice: 2n, gasLimit: 12000000n,
      ...(to ? { to } : {}), data }, { common }).sign(key);
    const result = await runTx(vm, { tx, block: block(height + 1, time) });
    if (result.execResult.exceptionError) throw Error("Demo contract declined this transaction.");
    height++;
    if (!replay) book.entries.push({ to, data, time });
    const receipt = { hash: hexlify(tx.hash()), blockNumber: height, status: 1, from: owner, to, chainId: 31337 };
    return { address: result.createdAddress && getAddress(result.createdAddress.toString()), wait: async () => receipt };
  }
  for (const entry of book.entries) await transact(entry.to, entry.data, entry.time, true);
  let queue = Promise.resolve();
  function contract(name, target) {
    const abi = new Interface(artifacts[name].abi);
    return new Proxy({}, { get(_, method) {
      return (...args) => {
        const frag = abi.getFunction(method);
        const data = abi.encodeFunctionData(frag, args);
        if (!["view", "pure"].includes(frag.stateMutability)) return transact(target, data);
        const read = queue.then(async () => {
          await vm.stateManager.checkpoint();
          try {
            const result = await vm.evm.runCall({ to: createAddressFromString(target), caller: sender,
              data: getBytes(data), block: block(height, now()), gasLimit: 12000000n, isStatic: true });
            if (result.execResult.exceptionError) throw Error("Could not read the demo contract.");
            const values = abi.decodeFunctionResult(frag, result.execResult.returnValue);
            return values.length === 1 ? values[0] : values;
          } finally { await vm.stateManager.revert(); }
        });
        queue = read.catch(() => {});
        return read;
      };
    } });
  }
  const contacts = { Mina: getAddress(id(book.seed + ":mina").slice(-40)), Landlord: getAddress(id(book.seed + ":rent").slice(-40)) };
  const addrs = book.addrs;
  if (fresh) {
    async function deploy(name, args) {
      const art = artifacts[name];
      const data = concat(["0x" + art.evm.bytecode.object, new Interface(art.abi).encodeDeploy(args)]);
      return (await transact(null, data)).address;
    }
    addrs.token = await deploy("LabUSD", []);
    addrs.flex = await deploy("LabPosition", [addrs.token, 0, 300]);
    addrs.term = await deploy("LabPosition", [addrs.token, 7 * 86400, 500]);
    addrs.pocket = await deploy("Pocket", [addrs.token, addrs.flex, addrs.term, contacts.Landlord]);
    const token = contract("LabUSD", addrs.token);
    for (const address of [addrs.flex, addrs.term]) await token.mint(address, 1000000n * UNIT);
    await token.mint(owner, 10000n * UNIT);
    await token.approve(addrs.pocket, 10000n * UNIT);
  }
  const lab = { owner, contacts, addrs, cash: contract("LabUSD", addrs.token),
    flex: contract("LabPosition", addrs.flex), term: contract("LabPosition", addrs.term),
    pocket: contract("Pocket", addrs.pocket), rpc: { async send(method, args) {
      if (method === "evm_increaseTime") book.offset += args[0];
      else if (method !== "evm_mine") throw Error("Unknown clock operation.");
    } } };
  async function record(pending, label) {
    const receipt = await (await pending).wait();
    book.proofs[receipt.hash] = receipt;
    book.receipts[label] = receipt.hash;
  }
  function interpret(text, contacts) {
    const intent = command(text, contacts);
    if (!intent) throw Error("Try “Send 150 to Mina” or ask how much is available.");
    return intent;
  }
  desk = createDesk({ lab, now, record, receipts: book.receipts, interpret });
  saved = stored;
}
export const receiptURL = tx => "/receipt?tx=" + tx;
export async function request(route, body) {
  return navigator.locks.request(slot, async () => {
    try {
      await restore();
      await desk.settleDue();
      const result = route === "state" ? await desk.state() : await desk.change("/api/" + route, body);
      const encoded = json(book);
      if (encoded !== saved) localStorage.setItem(slot, encoded);
      saved = encoded;
      return JSON.parse(json(result));
    } catch (error) {
      desk = undefined;
      throw error;
    }
  });
}
