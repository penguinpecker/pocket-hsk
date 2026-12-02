const explorer = "https://testnet-explorer.hskchain.net";
function link(list, text, path) {
  const li = document.createElement("li");
  const a = document.createElement("a");
  a.href = explorer + path;
  a.textContent = text;
  li.append(a);
  list.append(li);
}
const status = document.getElementById("status");
try {
  const result = await fetch("/onchain-proof.json");
  if (!result.ok) throw Error();
  const proof = await result.json();
  if (proof.chainId !== 133 || proof.network !== "public HSK testnet") throw Error();
  status.textContent = "At block " + proof.verifiedAtBlock.toLocaleString("en-US") + ", Mina held " +
    proof.balancesLabUSDC.mina + " labUSDC and the landlord held " + proof.balancesLabUSDC.landlord + " labUSDC.";
  const history = document.getElementById("payments");
  const setup = document.getElementById("setupProof");
  for (const [step, description] of Object.entries({
    open: "Fund 1,000 and protect 300 for rent", send: "Send 150 to Mina",
    schedule: "Schedule 400 for maturity", payBill: "Pay 300 to the landlord",
    execute: "Settle the scheduled 400 to Mina",
  })) link(history, description, "/tx/" + proof.transactions[step].hash);
  link(setup, "Pocket contract", "/address/" + proof.pocket);
  for (const [step, description] of Object.entries({
    token: "Deploy labUSDC", flex: "Deploy flexible position", term: "Deploy three-minute position",
    pocket: "Deploy Pocket", mint: "Mint 1,000 labUSDC", approve: "Approve the deposit",
  })) link(setup, description, "/tx/" + proof.transactions[step].hash);
  document.getElementById("record").hidden = false;
} catch {
  status.textContent = "Could not load the public receipts. Reload this page to retry.";
}
