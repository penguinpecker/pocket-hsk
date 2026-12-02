import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { id } from "ethers";
import { billSchedule } from "../lib/allocation.mjs";
import { startLab } from "../scripts/lab.mjs";
import { allocation, amount, quote, recipient, UNIT } from "../lib/policy.mjs";
let lab, snap, dir;
const U = (n) => BigInt(n) * UNIT;
const offers = {
  lockSeconds: 604800,
  flexBps: 300,
  termBps: 500,
  flexBudget: U(1000),
  termBudget: U(1000),
  flexFee: 0,
  termFee: 0,
};
async function mine(seconds) {
  await lab.rpc.send("evm_increaseTime", [seconds]);
  await lab.rpc.send("evm_mine", []);
}
async function tx(p) {
  return (await p).wait();
}
async function open(bill = 300, term = 200) {
  await tx(
    lab.pocket.open(
      U(1000),
      U(bill),
      Number((await lab.rpc.getBlock("latest")).timestamp) + 3 * 86400,
      U(term),
    ),
  );
}
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "pocket-contract-"));
  lab = await startLab(dir, Number(process.env.TEST_RPC_PORT || 48548));
  snap = await lab.rpc.send("evm_snapshot", []);
});
after(async () => {
  if (lab) {
    const exit = once(lab.anvil, "exit");
    lab.anvil.kill("SIGTERM");
    await exit;
    lab.rpc.destroy();
  }
  if (dir) rmSync(dir, { recursive: true, force: true });
});
async function clean() {
  await lab.rpc.send("evm_revert", [snap]);
  snap = await lab.rpc.send("evm_snapshot", []);
}
test("allocation satisfies the bill and instant-spend constraints", () => {
  assert.deepEqual(allocation(U(1000), U(300), U(500), 3, offers), {
    reserve: U(300),
    flex: U(500),
    term: U(200),
  });
  assert.throws(() => allocation(U(1000), U(600), U(500), 3, offers));
  assert.throws(() => allocation(U(1000), 0n, 0n, 0, offers));
});
test("input handling rejects missing precision and malformed recipients", () => {
  for (const v of ["1e3", "-1", "0", "1.1234567", "NaN", "", "1,000"])
    assert.throws(() => amount(v));
  assert.equal(amount("0.000001"), 1n);
  assert.throws(() => recipient("0x" + "0".repeat(40), {}));
  assert.equal(recipient("mina", lab.contacts), lab.contacts.Mina);
});
test("deposit, allocation, exact transfer and protected reserve", async () => {
  await clean();
  await open();
  let b = await lab.pocket.balances();
  assert.equal(b.cash, U(300));
  assert.equal(b.available / UNIT, 500n);
  await tx(lab.pocket.send(id("first"), lab.contacts.Mina, U(150), 0));
  b = await lab.pocket.balances();
  assert.equal(await lab.cash.balanceOf(lab.contacts.Mina), U(150));
  assert.equal(b.cash, U(300));
  assert.equal(b.available / UNIT, 350n);
  await assert.rejects(
    lab.pocket.send(id("second"), lab.contacts.Mina, U(400), 0),
  );
  await assert.rejects(
    lab.pocket.send(id("first"), lab.contacts.Mina, U(150), 0),
  );
});
test("a signed reserve override reduces the bill only by the actual shortfall", async () => {
  await clean();
  await open();
  await tx(lab.pocket.send(id("first"), lab.contacts.Mina, U(150), 0));
  await tx(lab.pocket.send(id("second"), lab.contacts.Mina, U(400), U(50)));
  assert.equal(await lab.cash.balanceOf(lab.contacts.Mina), U(550));
  const reserve = await lab.pocket.reserve();
  assert.ok(reserve >= U(250) && reserve < U(251));
  await mine(3 * 86400 + 1);
  await tx(lab.pocket.payBill());
  assert.equal(await lab.cash.balanceOf(lab.contacts.Landlord), reserve);
  await assert.rejects(lab.pocket.payBill());
});
test("schedule is backed, cannot execute early or twice, and survives bill execution", async () => {
  await clean();
  await open();
  await tx(lab.pocket.send(id("first"), lab.contacts.Mina, U(150), 0));
  const k = id("queued");
  await tx(lab.pocket.schedule(k, lab.contacts.Mina, U(400)));
  await assert.rejects(lab.pocket.execute(k));
  await assert.rejects(
    lab.pocket.schedule(id("another"), lab.contacts.Mina, U(200)),
  );
  await assert.rejects(
    lab.pocket.send(id("overspend"), lab.contacts.Mina, U(160), 0),
  );
  await mine(3 * 86400 + 1);
  await tx(lab.pocket.payBill());
  assert.equal(await lab.cash.balanceOf(lab.contacts.Landlord), U(300));
  await mine(4 * 86400 + 1);
  await tx(lab.pocket.execute(k));
  assert.equal(await lab.cash.balanceOf(lab.contacts.Mina), U(550));
  assert.equal(await lab.pocket.scheduledAmount(), 0n);
  await assert.rejects(lab.pocket.execute(k));
});
test("cancel releases funds and prevents later execution", async () => {
  await clean();
  await open();
  const k = id("cancel");
  await tx(lab.pocket.schedule(k, lab.contacts.Mina, U(600)));
  await tx(lab.pocket.cancel(k));
  assert.equal(await lab.pocket.scheduledAmount(), 0n);
  await mine(8 * 86400);
  await assert.rejects(lab.pocket.execute(k));
});
test("only owner can move or commit funds; lock is enforced inside the strategy", async () => {
  await clean();
  await open();
  const intruder = lab.pocket.connect(await lab.rpc.getSigner(1));
  await assert.rejects(intruder.send(id("bad"), lab.contacts.Mina, U(1), 0));
  await assert.rejects(intruder.schedule(id("bad"), lab.contacts.Mina, U(1)));
  await assert.rejects(lab.pocket.open(U(10), 0, 2000000000, 0));
  await assert.rejects(
    lab.pocket.send(id("all"), lab.contacts.Mina, U(1000), U(300)),
  );
});
test("zero reserve and zero term allow an entirely flexible wallet", async () => {
  await clean();
  await open(0, 0);
  await tx(lab.pocket.send(id("all"), lab.contacts.Mina, U(1000), 0));
  assert.equal(await lab.cash.balanceOf(lab.contacts.Mina), U(1000));
});
test("quote refuses unknown funding, preserves six-decimal amounts", () => {
  const s = {
    available: U(350),
    reserve: U(300),
    total: U(850),
    scheduled: 0n,
    now: 1,
    unlock: 10,
  };
  assert.equal(quote(s, U(400)).short, U(50));
  assert.equal(quote(s, U(900)).canOverride, false);
  assert.equal(quote(s, U(400)).canSchedule, true);
});

test("planner skips a higher headline rate if funding or fees erase the premium", () => {
  for (const changed of [
    { termFee: U(2) },
    { termBps: 200 },
    { termBudget: 0n },
  ]) {
    const plan = allocation(U(1000), U(300), U(500), 3, {
      ...offers,
      ...changed,
    });
    assert.equal(plan.term, 0n);
    assert.equal(plan.flex, U(700));
  }
});
test("repeat deposits add same-day liquidity, keep the original maturity and reject duplicate IDs", async () => {
  await clean();
  await open();
  const before = await lab.term.readyAt(lab.addrs.pocket);
  await tx(lab.pocket.topUp(id("more"), U(100)));
  await assert.rejects(lab.pocket.topUp(id("more"), U(100)));
  assert.equal((await lab.pocket.balances()).available / UNIT, 600n);
  assert.equal(await lab.pocket.reserve(), U(300));
  assert.equal(await lab.term.readyAt(lab.addrs.pocket), before);
});

test("Friday reserve uses the next Friday morning in UTC", () => {
  const t = Date.parse("2026-12-02T15:00:00Z") / 1000;
  const d = billSchedule("friday", t);
  assert.equal(
    new Date(d.due * 1000).toISOString(),
    "2026-12-04T09:00:00.000Z",
  );
  assert.equal(billSchedule("friday", d.due).due, d.due + 7 * 86400);
  assert.throws(() => billSchedule("bad", t));
});
