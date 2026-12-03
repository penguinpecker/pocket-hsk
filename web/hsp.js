import { mine } from "/wallet-transaction.js";
const $ = (x) => document.getElementById(x);
let session, config, account, order, provider;
const storage = "pocket.hsp.order";
async function call(step, body = {}) {
  const r = await fetch("/api/hsp/" + step, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-pocket-session": session,
    },
    body: JSON.stringify(body),
  });
  const v = await r.json();
  if (!r.ok) throw Error(v.error);
  return v;
}
function show(o) {
  order = o;
  $("connect").hidden = true;
  localStorage.setItem(storage, o.key);
  $("order").hidden = true;
  $("progress").hidden = false;
  $("summary").textContent =
    "Stage: " +
    o.stage +
    "\nTeam: " +
    o.merchant +
    "\nPayer: " +
    o.payer +
    "\nRecipient: " +
    o.to +
    "\nUSDC: " +
    ethers.formatUnits(o.raw, 6) +
    "\nFlow: " +
    (o.flow_id || "awaiting gateway") +
    "\nGateway: " +
    (o.status || "pending") +
    (o.status
      ? " · team attribution " + (o.attributed ? "verified" : "unverified")
      : "") +
    (o.tx ? "\nTransaction: " + o.tx : "");
  $("again").hidden = !(
    o.stage === "failed" ||
    (o.stage === "confirmed" && o.status === "payment-finalized")
  );
  const labels = {
    ordered: "Prepare HSP quote",
    prepared: "Review & sign exact payment",
    signed: "Approve submission to HSP",
  };
  $("next").hidden = !labels[o.stage];
  $("next").textContent = labels[o.stage] || "";
}
let busy = false;
function action(fn) {
  return async (e) => {
    e?.preventDefault();
    if (busy) return;
    busy = true;
    const active = [...document.querySelectorAll("button:not(:disabled)")];
    active.forEach((b) => (b.disabled = true));
    try {
      $("message").textContent = "Working…";
      await fn();
      $("message").textContent = "";
    } catch (err) {
      $("message").textContent = err.shortMessage || err.message;
    } finally {
      busy = false;
      active.forEach((b) => (b.disabled = false));
    }
  };
}
async function wallet() {
  if (!window.ethereum) throw Error("A browser testnet wallet is required.");
  provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  account = await (await provider.getSigner()).getAddress();
}
async function vault(p, chainId, token) {
  await wallet();
  if (Number((await provider.getNetwork()).chainId) !== Number(chainId))
    throw Error("Switch your wallet to the quoted QA testnet.");
  const v = new ethers.Contract(
    p,
    [
      "function owner() view returns(address)",
      "function asset() view returns(address)",
      "function balances() view returns(uint256,uint256,uint256,uint256,uint256)",
      "function payments(bytes32) view returns(address payee,uint256 amount,uint256 due,uint8 status)",
      "function send(bytes32,address,uint256,uint256)",
    ],
    await provider.getSigner(),
  );
  if ((await v.owner()) !== account || (await v.asset()) !== token)
    throw Error(
      "Pocket owner or settlement asset mismatch. Local demo tokens cannot fund QA orders.",
    );
  return v;
}
$("connect").onclick = action(async () => {
  const options = await call("config");
  await wallet();
  config = options.find((x) => x.chainId === Number(window.ethereum.chainId));
  if (!config)
    throw Error(
      "Select one of these supported USDC test networks: " +
        options.map((x) => x.chainId).join(", "),
    );
  $("payer").value = account;
  $("terms").textContent = "QA chain " + config.chainId + " · " + config.token;
  $("order").hidden = false;
});
$("order").onsubmit = action(async () => {
  const b = Object.fromEntries(new FormData($("order")));
  const v = await vault(b.pocket, config.chainId, config.token);
  if ((await v.balances())[4] < ethers.parseUnits(b.amount, 6))
    throw Error("Payment exceeds spendable funds.");
  const key = crypto.randomUUID();
  localStorage.setItem(storage, key);
  show(await call("create", { ...b, ...config, payer: account, key }));
});
$("next").onclick = action(async () => {
  if (order.stage === "ordered") {
    show(await call("prepare", { key: order.key }));
    return;
  }
  if (order.stage === "prepared") {
    const v = await vault(order.pocket, order.chainId, order.token);
    if (account !== order.payer) throw Error("Connect the original payer.");
    if (Date.parse(order.expires) <= Date.now()) {
      show(await call("prepare", { key: order.key }));
      throw Error("Quote renewed. Review the updated terms.");
    }
    const prior = await v.payments(order.drawId);
    if (prior.status === 0n) {
      if ((await v.balances())[4] < BigInt(order.raw))
        throw Error("Funds are now reserved.");
      $("message").textContent = "Confirm the withdrawal to your wallet.";
      await mine(v.send, order.drawId, account, order.raw, 0n);
    } else if (
      prior.status !== 2n ||
      prior.payee !== account ||
      prior.amount !== BigInt(order.raw)
    )
      throw Error("Existing draw conflicts with this payment.");
    $("message").textContent = "Sign the payment authorization in your wallet.";
    const signature = await window.ethereum.request({
      method: "eth_signTypedData_v4",
      params: [account, JSON.stringify(order.typed)],
    });
    show(await call("finalize", { key: order.key, signature }));
    return;
  }
  if (order.stage === "signed") {
    if (Date.parse(order.expires) <= Date.now()) {
      show(await call("prepare", { key: order.key }));
      throw Error("The old signature expired. Review the renewed quote.");
    }
    try {
      show(await call("submit", { key: order.key }));
    } catch (e) {
      show(await call("resume", { key: order.key }));
      throw e;
    }
  }
});
$("query").onclick = action(async () =>
  show(await call("query", { key: order.key })),
);
$("connect").disabled = true;
try {
  session = (await (await fetch("/api/state")).json()).session;
  if (!session) throw Error("Could not start checkout. Reload this page to retry.");
  $("connect").disabled = false;
  const key = localStorage.getItem(storage);
  if (key) show(await call("resume", { key }));
} catch (e) {
  $("message").textContent = e.message;
}
setInterval(() => {
  if (
    order &&
    ["submitted", "confirmed"].includes(order.stage) &&
    order.status !== "payment-finalized" &&
    !busy
  )
    $("query").click();
}, 15000);

$("again").onclick = action(async () => {
  if (
    !order ||
    !(
      order.stage === "failed" ||
      (order.stage === "confirmed" && order.status === "payment-finalized")
    )
  )
    throw Error("Resolve the current order first.");
  localStorage.removeItem(storage);
  order = null;
  $("connect").hidden = false;
  $("progress").hidden = true;
  $("order").hidden = true;
  $("message").textContent = "";
});
