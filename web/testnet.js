import { mine } from "/wallet-transaction.js";
import { allocation } from "/allocation.js";
const $ = (id) => document.getElementById(id);
let provider,
  signer,
  art,
  addr,
  chain,
  busy = false;
const key = () => "pocket.test." + chain + "." + addr;
function action(fn) {
  return async () => {
    if (busy) return;
    busy = true;
    const active = [...document.querySelectorAll("button:enabled, input:enabled, select:enabled")];
    active.forEach((b) => (b.disabled = true));
    try {
      if (!window.ethereum) throw Error("Browser wallet required.");
      $("msg").textContent = "Working…";
      await fn();
      if ($("msg").textContent === "Working…") $("msg").textContent = "";
    } catch (e) {
      $("msg").textContent = e.shortMessage || e.message;
    } finally {
      busy = false;
      active.forEach((b) => (b.disabled = false));
    }
  };
}
async function wallet() {
  provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  signer = await provider.getSigner();
  addr = await signer.getAddress();
  chain = Number((await provider.getNetwork()).chainId);
  if (![133, 11155111].includes(chain))
    throw Error("Select HSK Testnet (133) or Sepolia (11155111).");
}
$("assetMode").onchange = () => {
  $("assetField").hidden = $("assetMode").value !== "qa";
};
$("connect").onclick = action(async () => {
  await wallet();
  art = await (await fetch("/contracts.json")).json();
  $("pocket").value =
    JSON.parse(localStorage.getItem(key()) || "{}").pocket || "";
  $("desk").hidden = false;
  $("msg").textContent = "Connected to testnet " + chain + " as " + addr;
});
async function deploy(name, args) {
  $("msg").textContent =
    "Confirm deployment of " + name + " in your testnet wallet.";
  const f = new ethers.ContractFactory(
    art[name].abi,
    art[name].evm.bytecode.object,
    signer,
  );
  const c = await f.deploy(...args);
  await c.waitForDeployment();
  return c.target;
}
$("deploy").onclick = action(async () => {
  await wallet();
  const payee = ethers.getAddress($("landlord").value.trim());
  if (payee === ethers.ZeroAddress) throw Error("Invalid bill recipient.");
  const demo = $("assetMode").value === "demo";
  const token = demo
    ? await deploy("LabUSD", [])
    : ethers.getAddress($("token").value.trim());
  const cash = new ethers.Contract(
    token,
    [
      "function decimals() view returns(uint8)",
      "function mint(address,uint256)",
    ],
    signer,
  );
  if (Number(await cash.decimals()) !== 6)
    throw Error("Six-decimal test asset required.");
  const flex = await deploy("LabPosition", [token, 0, 300]),
    term = await deploy("LabPosition", [token, 604800, 500]),
    pocket = await deploy("Pocket", [token, flex, term, payee]);
  $("pocket").value = pocket;
  localStorage.setItem(key(), JSON.stringify({ pocket, token }));
  if (demo) {
    for (const to of [addr, flex, term])
      await (await cash.mint(to, ethers.parseUnits("10000", 6))).wait();
  }
  $("msg").textContent = "Deployed on testnet " + chain + ". Pocket: " + pocket;
});
async function getPocket() {
  await wallet();
  return new ethers.Contract(
    ethers.getAddress($("pocket").value.trim()),
    art.Pocket.abi,
    signer,
  );
}
$("fund").onclick = action(async () => {
  const p = await getPocket();
  if ((await p.owner()) !== addr || (await p.opened()))
    throw Error("Use your own unfunded Pocket.");
  const d = ethers.parseUnits($("deposit").value, 6),
    r = ethers.parseUnits($("reserve").value, 6),
    f = ethers.parseUnits($("flex").value, 6),
    days = Number($("days").value);
  if (
    r < 0n ||
    f < 0n ||
    d <= 0n ||
    r + f > d ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 365
  )
    throw Error("Review amount and bill settings.");
  const abi = [
    "function annualBps() view returns(uint256)",
    "function rewardBudget() view returns(uint256)",
    "function delay() view returns(uint256)",
  ];
  const liquid = new ethers.Contract(await p.flexible(), abi, provider),
    term = new ethers.Contract(await p.term(), abi, provider);
  const plan = allocation(d, r, f, days, {
    flexBps: await liquid.annualBps(),
    termBps: await term.annualBps(),
    flexBudget: await liquid.rewardBudget(),
    termBudget: await term.rewardBudget(),
    lockSeconds: await term.delay(),
    flexFee: 0,
    termFee: 0,
  });
  const cash = new ethers.Contract(
    await p.asset(),
    [
      "function balanceOf(address) view returns(uint256)",
      "function approve(address,uint256) returns(bool)",
    ],
    signer,
  );
  if ((await cash.balanceOf(addr)) < d)
    throw Error("Insufficient test balance.");
  await (await cash.approve(p.target, d)).wait();
  const receipt = await mine(p.open, d, r, (await provider.getBlock("latest")).timestamp + 86400 * days, plan.term);
  $("msg").textContent = "Funded. Transaction " + receipt.hash;
  await show();
});
async function show() {
  const p = await getPocket();
  const b = await p.balances();
  $("result").textContent =
    "Chain " +
    chain +
    "\nTotal " +
    ethers.formatUnits(b.total, 6) +
    " USDC\nAvailable " +
    ethers.formatUnits(b.available, 6) +
    " USDC\nRent " +
    ethers.formatUnits(await p.reserve(), 6) +
    " USDC";
}
$("read").onclick = action(show);
let draft;
$("preview").onclick = action(async () => {
  const p = await getPocket(),
    balance = await p.balances(),
    amount = ethers.parseUnits($("payAmount").value, 6),
    to = ethers.getAddress($("recipient").value);
  if (amount <= 0n || to === ethers.ZeroAddress || (await p.owner()) !== addr)
    throw Error("Review payer, amount and recipient.");
  const reserve = await p.reserve(),
    scheduled = await p.scheduledAmount(),
    available = balance.available,
    short = amount > available ? amount - available : 0n;
  draft = {
    pocket: p.target,
    chain,
    payer: addr,
    amount,
    to,
    available,
    short,
    key: ethers.id(crypto.randomUUID()),
  };
  const sendNow = amount < available ? amount : available;
  $("pay").textContent = "Send " + ethers.formatUnits(sendNow, 6) + " USDC";
  $("choiceText").textContent =
    "To " +
    to +
    " · " +
    ethers.formatUnits(amount, 6) +
    " USDC. Spendable " +
    ethers.formatUnits(available, 6) +
    " USDC.";
  $("pay").hidden = available <= 0n;
  $("queue").hidden = !short || amount > balance.total - reserve - scheduled;
  $("override").hidden =
    !short || short > reserve || amount > balance.total - scheduled;
  if (!$("override").hidden)
    $("override").textContent = "Use " + ethers.formatUnits(short, 6) + " USDC of rent and send " + ethers.formatUnits(amount, 6);
  if ($("pay").hidden && $("queue").hidden && $("override").hidden)
    $("choiceText").textContent += " Insufficient spendable funds.";
  $("choices").hidden = false;
});
for (const id of ["pay", "queue", "override"])
  $(id).onclick = action(async () => {
    const p = await getPocket(),
      q = draft;
    if (!q || p.target !== q.pocket || addr !== q.payer || chain !== q.chain)
      throw Error("Review this payment again.");
    if (id === "override" && q.short <= 0n)
      throw Error("A new quote is required.");
    const receipt = id === "queue"
      ? await mine(p.schedule, q.key, q.to, q.amount)
      : await mine(p.send, q.key, q.to,
        id === "pay" && q.amount > q.available ? q.available : q.amount,
        id === "override" ? q.short : 0n);
    $("choices").hidden = true;
    draft = null;
    $("msg").textContent = "Testnet transaction " + receipt.hash;
    await show();
  });
for (const el of ["recipient", "payAmount", "pocket"])
  $(el).oninput = () => {
    draft = null;
    $("choices").hidden = true;
  };
$("due").onclick = action(async () => {
  const p = await getPocket(),
    now = (await provider.getBlock("latest")).timestamp;
  let n = 0;
  if ((await p.reserve()) > 0n && (await p.billDue()) <= now) {
    await mine(p.payBill);
    n++;
  }
  for (let i = 0; i < Number(await p.count()); i++) {
    const k = await p.ids(i),
      pay = await p.payments(k);
    if (pay.status === 1n && pay.due <= now) {
      await mine(p.execute, k);
      n++;
    }
  }
  $("msg").textContent = n + " due transactions settled.";
  await show();
});

function resetConnection() {
  draft = null;
  $("choices").hidden = true;
  $("desk").hidden = true;
  $("pocket").value = "";
  $("result").textContent = "";
  $("msg").textContent = "Wallet connection changed. Reconnect to continue.";
}
for (const event of ["accountsChanged", "chainChanged", "disconnect"])
  window.ethereum?.on?.(event, resetConnection);
