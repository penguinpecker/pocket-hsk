import { command } from "./commands.mjs";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { amount, recipient } from "./policy.mjs";
export async function interpret(text, contacts) {
  const parsed = command(text, contacts);
  if (parsed) return parsed;
  if (process.platform === "darwin" && existsSync("build/pocket-intent")) {
    const p = await new Promise((resolve, reject) => {
      const child = execFile(
        "build/pocket-intent",
        [],
        { timeout: 18000, maxBuffer: 8192 },
        (err, out) => {
          if (err)
            return reject(
              Error(
                "The on-device model could not interpret this. Use “Send 150 to Mina” to request an explicit preview.",
              ),
            );
          try {
            resolve(JSON.parse(out));
          } catch {
            reject(Error("Could not read the proposed instruction."));
          }
        },
      );
      child.stdin.on("error", () => {});
      child.stdin.end(text);
    });
    if (p.intent === "payment") {
      const n = amount(p.amount);
      const numbers = text.match(/(?<![\w.])\d+(?:\.\d+)?(?![\w.])/g) ?? [];
      const literalName =
        typeof p.recipient === "string" &&
        p.recipient.trim() !== "" &&
        text.toLowerCase().includes(p.recipient.trim().toLowerCase());
      if (
        !literalName ||
        !numbers.some((v) => {
          try {
            return amount(v) === n;
          } catch {
            return false;
          }
        })
      )
        throw Error("Please specify the exact amount and recipient.");
      return {
        intent: "payment",
        amount: p.amount,
        to: recipient(p.recipient, contacts),
        source: "on-device model",
      };
    }
    if (["rent", "balance", "maturity"].includes(p.intent))
      return { intent: p.intent, source: "on-device model" };
  }
  if (/\b(rent|bill|reserve)\b/i.test(text))
    return { intent: "rent", source: "command" };
  if (/\b(unlock|maturity|mature)\b/i.test(text))
    return { intent: "maturity", source: "command" };
  if (/\b(balance|spendable|available)\b/i.test(text))
    return { intent: "balance", source: "command" };
  throw Error("Try “Send 150 to Mina” or ask how much is available.");
}
