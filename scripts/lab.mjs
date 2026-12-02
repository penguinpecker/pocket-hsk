import { spawn } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  Contract,
  ContractFactory,
  JsonRpcProvider,
} from "ethers";
import { UNIT } from "../lib/policy.mjs";

export async function startLab(
  dir,
  rpcPort,
  chainId = 31337,
  forkBlock = null,
) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const url = "http://127.0.0.1:" + rpcPort;
  // Refuse to reuse a listener, especially an unrelated RPC node.
  try {
    await fetch(url, { signal: AbortSignal.timeout(450) });
    throw Error("RPC port already in use");
  } catch (e) {
    if (e.message === "RPC port already in use") throw e;
  }
  const anvil = spawn(
    process.env.ANVIL_BIN || "anvil",
    [
      "--host",
      "127.0.0.1",
      "--port",
      String(rpcPort),
      "--chain-id",
      String(chainId),
      ...(forkBlock
        ? [
            "--fork-url",
            "https://testnet.hsk.xyz",
            "--fork-block-number",
            String(forkBlock),
          ]
        : []),
      "--silent",
      "--no-cors",
      "--state",
      join(dir, "chain.json"),
      "--state-interval",
      "1",
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  let fail;
  anvil.on("error", (e) => {
    fail = e;
  });
  anvil.on("exit", (c) => {
    fail = Error("Local EVM exited (" + c + ")");
  });
  try {
    for (let i = 0; i < 90; i++) {
      if (fail) throw fail;
      try {
        const r = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id: 1,
            jsonrpc: "2.0",
            method: "eth_chainId",
            params: [],
          }),
        });
        if ((await r.json()).result === "0x" + chainId.toString(16)) break;
      } catch {}
      await delay(100);
      if (i === 89) throw Error("Local EVM startup timed out");
    }
    const rpc = new JsonRpcProvider(url, chainId, { cacheTimeout: -1 });
    rpc.pollingInterval = 75;
    const signer = await rpc.getSigner(0),
      owner = await signer.getAddress();
    const contacts = {
      Mina: await (await rpc.getSigner(1)).getAddress(),
      Landlord: await (await rpc.getSigner(2)).getAddress(),
    };
    const artifacts = JSON.parse(readFileSync("build/contracts.json"));
    const file = join(dir, "addresses.json");
    async function deploy(name, args) {
      const data = artifacts[name];
      const factory = new ContractFactory(
        data.abi,
        data.evm.bytecode.object,
        signer,
      );
      const c = await factory.deploy(...args);
      await c.waitForDeployment();
      return c.target;
    }
    let addrs;
    if (existsSync(file)) {
      addrs = JSON.parse(readFileSync(file));
      if ((await rpc.getCode(addrs.pocket)) === "0x")
        throw Error("Saved chain state and contract addresses disagree.");
    } else {
      const token = await deploy("LabUSD", []),
        flex = await deploy("LabPosition", [token, 0, 300]),
        term = await deploy("LabPosition", [token, 7 * 86400, 500]);
      const pocket = await deploy("Pocket", [
        token,
        flex,
        term,
        contacts.Landlord,
      ]);
      const cash = new Contract(token, artifacts.LabUSD.abi, signer);
      for (const addr of [flex, term])
        await (await cash.mint(addr, 1000000n * UNIT)).wait();
      await (await cash.mint(owner, 10000n * UNIT)).wait();
      await (await cash.approve(pocket, 10000n * UNIT)).wait();
      addrs = { token, flex, term, pocket };
      await delay(1200);
      writeFileSync(file + ".tmp", JSON.stringify(addrs));
      renameSync(file + ".tmp", file);
    }
    return {
      rpc,
      anvil,
      owner,
      contacts,
      addrs,
      pocket: new Contract(addrs.pocket, artifacts.Pocket.abi, signer),
      cash: new Contract(addrs.token, artifacts.LabUSD.abi, signer),
      flex: new Contract(addrs.flex, artifacts.LabPosition.abi, rpc),
      term: new Contract(addrs.term, artifacts.LabPosition.abi, rpc),
    };
  } catch (e) {
    anvil.kill("SIGTERM");
    throw e;
  }
}
