import { id as hash } from "ethers";
import { billSchedule } from "./allocation.mjs";
import { allocation, amount, quote, recipient } from "./policy.mjs";
export function createDesk({ lab, now, record, receipts, interpret, checkout }) {
  const { rpc, pocket, contacts, cash, addrs } = lab;
  async function offers() {
    const [flexBps, termBps, flexBudget, termBudget, lockSeconds] =
      await Promise.all([
        lab.flex.annualBps(),
        lab.term.annualBps(),
        lab.flex.rewardBudget(),
        lab.term.rewardBudget(),
        lab.term.delay(),
      ]);
    return {
      flexBps,
      termBps,
      flexBudget,
      termBudget,
      lockSeconds,
      flexFee: 0n,
      termFee: 0n,
    };
  }
  async function state() {
    const [
      balances,
      reserve,
      scheduled,
      due,
      opened,
      unlock,
      time,
      count,
      external,
      billBalance,
      minaBalance,
    ] = await Promise.all([
      pocket.balances(),
      pocket.reserve(),
      pocket.scheduledAmount(),
      pocket.billDue(),
      pocket.opened(),
      lab.term.readyAt(addrs.pocket),
      now(),
      pocket.count(),
      cash.balanceOf(lab.owner),
      cash.balanceOf(contacts.Landlord),
      cash.balanceOf(contacts.Mina),
    ]);
    const [cashAmount, flex, locked, total, available] = balances;
    const history = [];
    for (let i = Number(count) - 1; i >= Math.max(0, Number(count) - 40); i--) {
      const key = await pocket.ids(i),
        p = await pocket.payments(key);
      history.push({
        key,
        to: p.payee,
        amount: p.amount,
        due: Number(p.due),
        status: ["", "Scheduled", "Paid", "Cancelled"][Number(p.status)],
        hash: receipts[key] || null,
      });
    }
    return {
      offers: await offers(),
      opened,
      total,
      available,
      reserve,
      scheduled,
      cash: cashAmount,
      flex,
      locked,
      unlock: Number(unlock),
      now: time,
      billDue: Number(due),
      external,
      billBalance,
      minaBalance,
      owner: lab.owner,
      contacts,
      contracts: addrs,
      history,
      depositTx: receipts.deposit,
      billTx: receipts.bill,
      network: "Local EVM · 31337",
    };
  }
  function allowedAddress(value) {
    const a = recipient(value, contacts);
    if (Object.values(addrs).includes(a))
      throw Error("Choose a different recipient.");
    return a;
  }
  async function compose(b) {
    const s = await state();
    if (!s.opened) throw Error("Fund the wallet first.");
    const n = amount(b.amount);
    const to = allowedAddress(b.to);
    return {
      ...quote(s, n),
      to,
      unlock: s.unlock,
      reserve: s.reserve,
      due: s.billDue,
    };
  }
  async function settleDue() {
    if (!(await pocket.opened())) return;
    const t = await now();
    if ((await pocket.reserve()) > 0n && t >= Number(await pocket.billDue()))
      await record(pocket.payBill(), "bill");
    const count = Number(await pocket.count());
    for (let i = 0; i < count; i++) {
      const key = await pocket.ids(i),
        p = await pocket.payments(key);
      if (p.status === 1n && t >= Number(p.due))
        await record(pocket.execute(key), key);
    }
  }
  async function change(route, b) {
    if (route === "/api/interpret") return interpret(b.text, contacts);
    if (route.startsWith("/api/hsp/"))
      return checkout(route.slice("/api/hsp/".length), b);
    if (route === "/api/open") {
      if (await pocket.opened()) throw Error("This wallet is already funded.");
      const d = amount(b.deposit),
        r = amount(b.reserve, true),
        f = amount(b.flexible, true),
        { days, due } = billSchedule(b.days, await now()),
        plan = allocation(d, r, f, days, await offers());
      if (d > (await cash.balanceOf(lab.owner)))
        throw Error("Deposit exceeds the test wallet balance.");
      await record(pocket.open(d, r, due, plan.term), "deposit");
    } else if (route === "/api/topup") {
      if (!/^[a-zA-Z0-9-]{8,80}$/.test(b.requestId || ""))
        throw Error("Deposit request ID required.");
      const n = amount(b.amount),
        key = hash("deposit:" + b.requestId),
        prior = await pocket.deposits(key);
      if (prior === n) return state();
      if (prior !== 0n) throw Error("Deposit ID already used.");
      if (n > (await cash.balanceOf(lab.owner)))
        throw Error("Deposit exceeds your test balance.");
      await record(pocket.topUp(key, n), "topup");
    } else if (route === "/api/quote") {
      return compose(b);
    } else if (route === "/api/pay") {
      if (!/^[a-zA-Z0-9-]{8,80}$/.test(b.requestId || ""))
        throw Error("A valid payment request ID is required.");
      const key = hash(b.requestId),
        to = allowedAddress(b.to),
        n = amount(b.amount),
        limit = amount(b.reserveLimit || "0", true);
      if (!["send", "schedule"].includes(b.mode))
        throw Error("Invalid payment mode.");
      const prev = await pocket.payments(key);
      if (prev.status !== 0n) {
        if (prev.status === 3n) throw Error("This payment was cancelled.");
        if (prev.status === 1n && b.mode !== "schedule")
          throw Error("This request is already scheduled.");
        if (prev.payee !== to || prev.amount !== n)
          throw Error("Request ID already used for different terms.");
        return state();
      }
      const q = await compose(b);
      if (b.mode === "schedule") {
        if (!q.canSchedule)
          throw Error(
            "This payment cannot be scheduled against the available funds.",
          );
        await record(pocket.schedule(key, to, n), key);
      } else {
        if (q.short > limit || (!q.canSend && !q.canOverride))
          throw Error(
            "The bill reserve or an existing commitment would be breached.",
          );
        await record(pocket.send(key, to, n, limit), key);
      }
    } else if (route === "/api/cancel") {
      if (!/^0x[0-9a-f]{64}$/.test(b.key)) throw Error("Invalid payment ID.");
      await record(pocket.cancel(b.key), b.key);
    } else if (route === "/api/advance") {
      const s = await state();
      const deadline =
        b.until === "bill" ? s.billDue : b.until === "unlock" ? s.unlock : 0;
      if (deadline <= s.now)
        throw Error("There is no future deadline to advance to.");
      await rpc.send("evm_increaseTime", [deadline - s.now + 1]);
      await rpc.send("evm_mine", []);
      await settleDue();
    } else throw Error("Unknown operation.");
    return state();
  }
  return { state, change, settleDue };
}
