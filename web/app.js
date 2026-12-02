import { request, receiptURL } from "/desk-api.js";
import { allocation, billSchedule } from "/allocation.js";
const $ = (id) => document.getElementById(id);
const money = (n) =>
  (Number(n) / 1e6).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
function exact(value) {
  const n = BigInt(value);
  const fraction = String(n % 1000000n).padStart(6, "0").replace(/0+$/, "");
  return String(n / 1000000n) + (fraction ? "." + fraction : "");
}
const date = (t) =>
  new Date(t * 1000).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
let s,
  token = "",
  draft,
  busy = false;
function error(e) {
  $("error").textContent = e?.message || "";
  $("error").hidden = !e;
}
const api = (route, body) => request(route, body, token);
function elt(tag, text, cls) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function btn(text, fn) {
  const b = elt("button", text);
  b.type = "button";
  b.onclick = () => run(fn);
  return b;
}
async function run(fn) {
  if (busy) return;
  busy = true;
  error();
  try {
    await fn();
  } catch (e) {
    error(e);
  } finally {
    busy = false;
  }
}
function name(addr) {
  return (
    Object.keys(s.contacts).find((n) => s.contacts[n] === addr) ||
    addr.slice(0, 8) + "…" + addr.slice(-5)
  );
}
function row(label, detail, value, tx) {
  const el = elt("div", null, "activity-row"),
    desc = elt("div", label);
  desc.append(elt("small", detail));
  el.append(desc, elt("strong", value));
  if (tx) {
    const a = elt("a", "Receipt ↗");
    a.href = receiptURL(tx);
    a.target = "_blank";
    a.rel = "noopener";
    el.append(a);
  }
  return el;
}
function paint(data) {
  s = data;
  setupPreview();
  if (s.session) token = s.session;
  for (const k of ["available", "reserve", "flex", "locked"])
    $(k).textContent = money(s[k]);
  $("total").textContent = money(s.total) + " USDC";
  $("date").textContent = date(s.now) + " · UTC";
  $("billDate").textContent = s.billTx
    ? "Paid " + date(s.billDue) + " · landlord"
    : s.opened
      ? "Due " + date(s.billDue) + " · landlord"
      : "Cash set aside for rent";
  $("termDate").textContent =
    s.opened && s.unlock > 0
      ? (s.now >= s.unlock ? "Available since " : "Unlocks ") +
        date(s.unlock) +
        " · 5% demo rate"
      : "Seven-day lock · 5% demo rate";
  $("setup").hidden = s.opened;
  $("sendPanel").hidden = !s.opened;
  $("billTime").disabled = !s.opened || s.billDue <= s.now;
  $("termTime").disabled = !s.opened || s.unlock <= s.now;
  const bar = $("allocationBar");
  bar.replaceChildren();
  for (const k of ["cash", "flex", "locked"]) {
    const i = elt("i");
    i.style.flexGrow = Number(s[k]);
    bar.append(i);
  }
  const h = $("history");
  h.replaceChildren();
  for (const p of s.history) {
    const item = row(
      name(p.to),
      p.status + (p.status === "Scheduled" ? " for " + date(p.due) : ""),
      money(p.amount) + " USDC",
      p.hash,
    );
    if (p.status === "Scheduled")
      item.append(
        btn("Cancel", async () => {
          paint(await api("cancel", { key: p.key }));
          $("review").hidden = true;
        }),
      );
    h.append(item);
  }
  if (s.billTx)
    h.append(
      row(
        "Rent paid",
        "Protected bill",
        money(s.billBalance) + " USDC",
        s.billTx,
      ),
    );
  if (s.opened)
    h.append(row("Wallet funded", "Allocation opened", "", s.depositTx));
  else h.append(elt("div", "Your first deposit will appear here.", "empty"));
  $("activityCount").textContent =
    s.history.length === 1 ? "1 payment" : s.history.length + " payments";
  $("diagnostics").textContent =
    "Local EVM 31337 · test USDC. Mina received " +
    money(s.minaBalance) +
    " USDC. Landlord received " +
    money(s.billBalance) +
    " USDC. Clock controls advance this demo only.";
}
function setupPreview() {
  if (!s?.offers) return;
  try {
    const f = new FormData($("setup"));
    const micro = (k) => BigInt(Math.round(Number(f.get(k)) * 1e6));
    const a = allocation(
      micro("deposit"),
      micro("reserve"),
      micro("flexible"),
      billSchedule(f.get("days"), s.now).days,
      s.offers,
    );
    $("plan").textContent =
      money(a.term) +
      " USDC goes to the seven-day position. " +
      money(a.flex) +
      " USDC stays flexible.";
  } catch {
    $("plan").textContent =
      "Check that the deposit covers both spending targets.";
  }
}
$("setup").oninput = setupPreview;
setupPreview();
$("setup").onsubmit = (e) => {
  e.preventDefault();
  run(async () =>
    paint(await api("open", Object.fromEntries(new FormData(e.target)))),
  );
};
$("send").onsubmit = (e) => {
  e.preventDefault();
  run(async () => {
    const p = await api("interpret", { text: $("command").value });
    if (p.intent !== "payment") {
      const data = await api("state");
      paint(data);
      $("review").hidden = true;
      $("notice").textContent =
        p.intent === "rent"
          ? "Your rent reserve is " +
            money(data.reserve) +
            " USDC. Bill date: " +
            date(data.billDue) +
            "."
          : p.intent === "maturity"
            ? "The term position unlocks " + date(data.unlock) + "."
            : "You can spend " +
              money(data.available) +
              " USDC today after bills and commitments.";
      return;
    }
    draft = { to: p.to, amount: p.amount, requestId: crypto.randomUUID() };
    const q = await api("quote", draft);
    renderQuote(q);
  });
};
$("command").oninput = () => {
  $("review").hidden = true;
  $("notice").textContent = "";
  draft = null;
};
let depositRequest;
$("topup").oninput = () => (depositRequest = null);
$("topup").onsubmit = (e) => {
  e.preventDefault();
  run(async () => {
    paint(
      await api("topup", {
        ...Object.fromEntries(new FormData(e.target)),
        requestId: (depositRequest ??= crypto.randomUUID()),
      }),
    );
    $("review").hidden = true;
    depositRequest = null;
    $("notice").textContent = "Deposit added to the flexible position.";
  });
};
function renderQuote(q) {
  const box = $("review");
  box.hidden = false;
  box.replaceChildren();
  $("notice").textContent = "";
  box.append(
    elt(
      "strong",
      q.canSend
        ? "Ready to send"
        : q.canOverride
          ? "This touches protected money"
          : "Available funds are limited",
    ),
    elt(
      "p",
      q.canSend
        ? "Send " +
            exact(q.amount) +
            " USDC to " +
            name(q.to) +
            ". Your " +
            exact(q.reserve) +
            " USDC rent reserve stays intact."
        : "You can send " +
            exact(q.available) +
            " USDC today while keeping your rent and scheduled payments covered.",
    ),
    elt("code", q.to),
  );
  const act = elt("div", null, "options");
  box.append(act);
  async function pay(n, mode, limit = "0") {
    const data = await api("pay", {
      ...draft,
      amount: n,
      mode,
      reserveLimit: limit,
    });
    paint(data);
    box.hidden = true;
    $("notice").textContent =
      mode === "schedule"
        ? "Payment scheduled for " + date(q.unlock) + "."
        : n + " USDC paid to " + name(q.to) + ".";
    $("command").value = "Send 400 to Mina";
    draft = null;
  }
  if (q.canSend)
    act.append(
      btn("Confirm " + exact(q.amount) + " USDC", () =>
        pay(exact(q.amount), "send"),
      ),
    );
  if (q.canPart)
    act.append(
      btn("Send " + exact(q.available) + " now", () =>
        pay(exact(q.available), "send"),
      ),
    );
  if (q.canSchedule)
    act.append(
      btn("Schedule full amount", () => pay(exact(q.amount), "schedule")),
    );
  if (q.canOverride)
    act.append(
      btn("Review rent override", () => {
        box.replaceChildren(
          elt("strong", "Reduce rent by " + exact(q.short) + " USDC?"),
          elt(
            "p",
            "Your landlord will receive only " +
              exact(BigInt(q.reserve) - BigInt(q.short)) +
              " USDC from this reserve.",
          ),
          btn("Approve reserve use & send", () =>
            pay(exact(q.amount), "send", exact(q.short)),
          ),
          btn("Back", () => renderQuote(q)),
        );
      }),
    );
  if (!q.canSend && !q.canPart && !q.canOverride && !q.canSchedule)
    act.append(elt("small", "Insufficient uncommitted funds."));
}
for (const [key, until] of [
  ["billTime", "bill"],
  ["termTime", "unlock"],
])
  $(key).onclick = () =>
    run(async () => {
      paint(await api("advance", { until }));
      $("review").hidden = true;
      $("notice").textContent = "Clock advanced. Due payments reconciled.";
    });
try {
  paint(await api("state"));
} catch (e) {
  error(e);
}
setInterval(() => {
  if (!busy && document.visibilityState === "visible")
    run(async () => paint(await api("state")));
}, 15000);
