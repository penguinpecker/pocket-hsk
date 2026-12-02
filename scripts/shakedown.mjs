// Run from the Shakedown Brave driver with runPocket(S, productionUrl, axeScriptPath).
import assert from "node:assert/strict";
export async function runPocket(driver, base, axePath) {
  const checks = [], problems = [], http = [];
  const origin = new URL(base).origin;
  const ctx = await driver.ctx.browser().newContext({ viewport: { width: 1440, height: 900 } });
  const second = await driver.ctx.browser().newContext({ viewport: { width: 375, height: 812 } });
  const page = await ctx.newPage(), other = await second.newPage();
  function observe(p) {
    p.setDefaultTimeout(8000);
    p.on("pageerror", e => problems.push(e.message));
    p.on("response", r => { if (r.status() >= 400 && r.url().startsWith(origin)) http.push([new URL(r.url()).pathname, r.status()]); });
  }
  observe(page); observe(other);
  const button = (p, n) => p.getByRole("button", { name: n });
  const state = p => p.evaluate(async () => (await import("/desk-api.js")).request("state"));
  async function scan(p) {
    await p.addScriptTag({ path: axePath });
    const result = await p.evaluate(async () => ({
      overflow: document.documentElement.scrollWidth > innerWidth,
      issues: (await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a","wcag2aa","wcag21aa"] } })).violations.map(v => [v.id,v.nodes.map(n => n.target)]),
    }));
    assert.equal(result.overflow, false);
    assert.deepEqual(result.issues, []);
  }
  async function fund(p) {
    await p.goto(base);
    await p.locator("#plan").filter({hasText:"200.00"}).waitFor();
    await p.locator("[name=days]").selectOption("3");
    await button(p, "Fund test wallet").click();
    await p.locator("#sendPanel").waitFor();
    assert.equal((await state(p)).reserve, "300000000");
  }
  async function review(p, command) {
    await p.locator("#command").fill(command);
    await button(p,"Review payment").click();
    await p.locator("#review").waitFor();
  }
  try {
    await fund(page);
    await scan(page);
    await review(page,"Send 150 to Mina");
    await button(page,"Confirm 150 USDC").click();
    await page.getByText("150 USDC paid to Mina.").waitFor();
    assert.equal((await state(page)).minaBalance, "150000000");
    const href = await page.locator("#history a").first().getAttribute("href");
    const [receipt] = await Promise.all([page.waitForEvent("popup"), page.locator("#history a").first().click()]);
    await receipt.getByText("Confirmed", {exact:true}).waitFor();
    await scan(receipt); await receipt.close();
    await driver.shot(page, "production-payment");
    checks.push("Fund, allocate, send 150 and open the confirmed receipt");
    await other.goto(origin + href);
    await other.getByText("No receipt for this transaction in this browser.").waitFor();
    await scan(other);
    await other.goto(base);
    assert.equal((await state(other)).opened, false);
    assert.notEqual((await state(other)).owner, (await state(page)).owner);
    await scan(other);
    checks.push("Second visitor starts unfunded and cannot see the first receipt");
    await review(page,"Send 400 to Mina");
    await button(page,"Schedule full amount").click();
    await page.getByText(/Payment scheduled for/).waitFor();
    await page.reload();
    await button(page,"Cancel",{exact:true}).click();
    await page.getByText("Cancelled",{exact:true}).waitFor();
    assert.equal((await state(page)).scheduled, "0");
    await review(page,"Send 400 to Mina");
    await button(page,"Schedule full amount").click();
    await page.getByText(/Payment scheduled for/).waitFor();
    await page.reload();
    await page.locator("#controls summary").click();
    await page.locator("#billTime").click();
    await page.getByText("Rent paid",{exact:false}).first().waitFor();
    await page.locator("#termTime").click();
    await page.waitForFunction(()=>document.querySelector("#diagnostics").textContent.includes("Mina received 550.00"));
    const settled = await state(page);
    assert.equal(settled.minaBalance,"550000000");
    assert.equal(settled.billBalance,"300000000");
    assert.equal(settled.scheduled,"0");
    await driver.shot(page,"production-settled");
    checks.push("Schedule, cancel, reschedule, reload, pay rent 300 and settle 400 at maturity once");
    await fund(other);
    await review(other,"Send 650 to Mina");
    await button(other,"Review rent override").click();
    await button(other,"Approve reserve use & send").click();
    await other.getByText("650 USDC paid to Mina.").waitFor();
    const overrides = await state(other);
    assert.ok(BigInt(overrides.reserve) >= 150000000n && BigInt(overrides.reserve) < 150001000n);
    await other.getByText("Add to your wallet").click();
    await other.locator("#topup [name=amount]").fill("0.125");
    await button(other,"Deposit test USDC").click();
    await other.getByText("Deposit added to the flexible position.").waitFor();
    await review(other,"Send 1000 to Mina");
    await button(other,/Send .* now/).click();
    await other.locator("#notice").filter({hasText:/paid to Mina/}).waitFor();
    assert.equal((await state(other)).reserve,overrides.reserve);
    checks.push("Explicit rent override, six-decimal deposit and partial payment preserve the stated reserve");
    const sibling = await second.newPage(); observe(sibling);
    await sibling.goto(base);
    await sibling.locator("#sendPanel").waitFor();
    const before = await state(other);
    const deposit = p => p.evaluate(async () => (await import("/desk-api.js")).request("topup",{amount:"5",requestId:"same-topup-in-two-tabs"}));
    await Promise.all([deposit(other), deposit(sibling)]);
    assert.equal(BigInt(before.external) - BigInt((await state(other)).external), 5000000n);
    await sibling.close();
    await other.locator("#command").fill("Send 0 to Mina");
    await button(other,"Review payment").click();
    await other.locator("#error").filter({hasText:"positive"}).waitFor();
    await other.locator("#command").fill("How much can I spend?");
    await button(other,"Review payment").click();
    await other.locator("#notice").filter({hasText:/available|spend/i}).waitFor();
    await other.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await scan(other);
    await driver.shot(other,"production-mobile");
    checks.push("Concurrent duplicate deposit in two tabs, invalid amount, balance question, mobile layout");
    await other.goto(origin + "/testnet");
    await other.evaluate(()=>{ Object.defineProperty(window,"ethereum",{value:undefined,configurable:true}); });
    await button(other,"Connect testnet wallet").click();
    await other.locator("#msg").filter({hasText:"Browser wallet required"}).waitFor();
    await scan(other);
    await other.addInitScript(() => {
      const listeners = {};
      let reject = true;
      const account = "0x0000000000000000000000000000000000000042";
      window.testChain = "0x1";
      Object.defineProperty(window, "ethereum", { configurable: true, value: {
        on: (name, fn) => { listeners[name] = fn; },
        request: async ({method}) => {
          if (method === "eth_requestAccounts" && reject) { reject = false; throw Object.assign(new Error("User rejected the request"), {code:4001}); }
          if (method === "eth_chainId") return window.testChain;
          if (["eth_accounts","eth_requestAccounts"].includes(method)) return [account];
          throw Error("Unexpected wallet call " + method);
        },
      } });
      window.simulateDisconnect = () => listeners.disconnect?.();
    });
    await other.reload();
    await button(other, "Connect testnet wallet").click();
    await other.locator("#msg").filter({hasText:/reject/i}).waitFor();
    await button(other, "Connect testnet wallet").click();
    await other.locator("#msg").filter({hasText:"Select HSK Testnet"}).waitFor();
    await other.evaluate(() => { window.testChain = "0x85"; });
    await button(other, "Connect testnet wallet").click();
    await other.locator("#desk").waitFor();
    await other.evaluate(() => window.simulateDisconnect());
    await other.locator("#msg").filter({hasText:"Reconnect"}).waitFor();
    assert.equal(await other.locator("#desk").isVisible(), false);
    checks.push("Wallet refusal, wrong-network guard, reconnect on supported testnet and disconnect");
    await other.goto(origin + "/hsp");
    await button(other,"Connect QA and wallet").click();
    await other.waitForFunction(()=>!["", "Working…"].includes(document.querySelector("#message").textContent));
    const gateway = await other.locator("#message").innerText();
    await scan(other);
    await driver.shot(other,"production-checkout");
    assert.deepEqual(problems, []);
    assert.deepEqual(http.filter(([path,status]) => path !== "/api/hsp/config" || status !== 503), []);
    checks.push("Public testnet wallet entry, real QA gateway response, WCAG A/AA scan on all four routes");
    return { checks, gateway, http, pageErrors:problems };
  } finally { await ctx.close(); await second.close(); }
}
