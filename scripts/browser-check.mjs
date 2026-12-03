import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";

const record = process.argv.includes("--record");
const dir = mkdtempSync(join(tmpdir(), "pocket-browser-")),
  base = "http://127.0.0.1:4821";
const env = {
  ...process.env,
  POCKET_DATA: dir,
  PORT: "4821",
  POCKET_RPC_PORT: "48552",
};
const out = resolve("test-results");
mkdirSync(out, { recursive: true });
let server, browser, ctx;
async function start() {
  server = spawn(process.execPath, ["scripts/server.mjs"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stderr.on("data", (b) => {
    log += b;
  });
  server.stdout.on("data", (b) => {
    log += b;
  });
  for (let i = 0; i < 160; i++) {
    if (server.exitCode !== null) throw Error(log);
    try {
      if ((await fetch(base + "/api/state")).ok) return;
    } catch {}
    await wait(100);
  }
  throw Error("Server failed to start: " + log);
}
async function stop() {
  if (server && server.exitCode === null) {
    const done = once(server, "exit");
    server.kill("SIGTERM");
    await done;
  }
  server = null;
}
const hold = async (ms) => {
  if (record) await wait(ms);
};
try {
  await start();
  browser = await chromium.launch({ channel: "chrome", headless: true });
  ctx = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    ...(record
      ? { recordVideo: { dir: out, size: { width: 1280, height: 900 } } }
      : {}),
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(9000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base);
  await page.getByRole("button", { name: "Fund test wallet" }).waitFor();
  await hold(3600);
  await page.getByRole("button", { name: "Fund test wallet" }).click();
  await page.getByRole("button", { name: "Review payment" }).waitFor();
  assert.equal(await page.locator("#reserve").innerText(), "300.00");
  await hold(3300);
  const state = async () => await (await fetch(base + "/api/state")).json();
  let s = await state();
  assert.equal(s.opened, true);
  // Browser mutating endpoints require both a same-origin session and JSON.
  const foreign = await fetch(base + "/api/advance", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-pocket-session": s.session,
      origin: "https://other.example",
    },
    body: '{"until":"unlock"}',
  });
  assert.equal(foreign.status, 403);
  await page.getByRole("button", { name: "Review payment" }).click();
  await page.getByRole("button", { name: "Confirm 150 USDC" }).waitFor();
  await hold(2800);
  await page.getByRole("button", { name: "Confirm 150 USDC" }).click();
  await page.getByText("150 USDC paid to Mina.").waitFor();
  s = await state();
  assert.equal(s.minaBalance, "150000000");
  assert.equal(s.reserve, "300000000");
  const first = s.history[0];
  assert.equal(
    (await (await fetch(base + "/api/receipt?tx=" + first.hash)).json()).status,
    1,
  );
  await hold(2900);
  await page.locator("#command").fill("Send 400 to Mina");
  await page.getByRole("button", { name: "Review payment" }).click();
  await page.getByRole("button", { name: "Schedule full amount" }).waitFor();
  await hold(3500);
  await page.getByRole("button", { name: "Review rent override" }).click();
  await page
    .getByRole("button", { name: "Approve reserve use & send" })
    .waitFor();
  await hold(2500);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Schedule full amount" }).click();
  await page.getByText(/Payment scheduled for/).waitFor();
  s = await state();
  assert.equal(s.scheduled, "400000000");
  assert.equal(s.minaBalance, "150000000");
  await hold(1600);
  await page.reload();
  await page.getByRole("button", { name: "Cancel", exact: true }).waitFor();
  await page.locator("#controls summary").click();
  await page.getByRole("button", { name: "Advance to rent date" }).click();
  await page.getByText("Rent paid", { exact: false }).first().waitFor();
  s = await state();
  assert.equal(s.billBalance, "300000000");
  assert.equal(s.minaBalance, "150000000");
  await hold(2600);
  await page.getByRole("button", { name: "Advance to term maturity" }).click();
  await page.waitForFunction(() =>
    document
      .getElementById("diagnostics")
      .textContent.includes("Mina received 550.00"),
  );
  s = await state();
  assert.equal(s.scheduled, "0");
  assert.equal(s.minaBalance, "550000000");
  assert.equal(
    s.history.every((p) => p.status === "Paid"),
    true,
  );
  await hold(2500);
  await page.screenshot({
    path: join(out, "settled-desktop.png"),
    fullPage: true,
  });
  const video = record ? page.video() : null;
  if (record) {
    await ctx.close();
    ctx = null;
    mkdirSync("demo", { recursive: true });
    await video.saveAs(join(out, "walkthrough.webm"));
    await video.delete();
  } else {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: join(out, "settled-mobile.png"),
      fullPage: true,
    });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await page.goto(base + "/hsp");
    await page.getByRole("button", { name: "Connect QA and wallet" }).waitFor();
    await page.goto(base + "/testnet");
    await page
      .getByRole("button", { name: "Connect testnet wallet" })
      .waitFor();
    await wait(1200);
    await stop();
    await start();
    assert.equal((await state()).minaBalance, "550000000");
    assert.equal((await state()).history.length, 2);
    assert.equal(
      (await (await fetch(base + "/api/receipt?tx=" + first.hash)).json())
        .status,
      1,
    );
    await ctx.close();
    ctx = null;
  }
  assert.deepEqual(errors, []);
  console.log(
    "Browser verified: allocation, reserve, send, alternatives, schedule, rent, maturity, receipt" +
      (record
        ? " and screen recording."
        : ", mobile, QA entry, testnet entry, restart persistence."),
  );
} finally {
  if (ctx) await ctx.close();
  if (browser) await browser.close();
  await stop();
  rmSync(dir, { recursive: true, force: true });
}
