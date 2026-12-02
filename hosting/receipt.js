const tx = new URL(location.href).searchParams.get("tx");
const proof = /^0x[0-9a-f]{64}$/.test(tx) && JSON.parse(localStorage.getItem("pocket.evm.v1") || "{}").proofs?.[tx];
const root = document.getElementById("proof");
if (!proof) root.textContent = "No receipt for this transaction in this browser.";
else {
  const list = document.createElement("dl");
  root.append(list);
  for (const [label, value] of Object.entries({ Status: proof.status === 1 ? "Confirmed" : "Failed", Transaction: tx, Block: proof.blockNumber, From: proof.from, To: proof.to })) {
  const title = document.createElement("dt"), field = document.createElement("dd");
  title.textContent = label;
  field.textContent = value;
  list.append(title, field);
}
}
