import { recipient } from "./policy.mjs";
export function command(text, contacts) {
  if (typeof text !== "string" || text.trim().length < 2 || text.length > 300)
    throw Error("Enter a short wallet instruction.");
  const direct = text
    .trim()
    .match(/^(?:send|transfer|pay)\s+([0-9.]+)\s*(?:usdc\s+)?\s*to\s+(.+)$/i);
  if (direct)
    return {
      intent: "payment",
      amount: direct[1],
      to: recipient(direct[2], contacts),
      source: "command",
    };
  const inquiry = /^(?:how much|what|when|show|check)\b/i.test(text.trim());
  if (inquiry && /\b(rent|bill|reserve)\b/i.test(text))
    return { intent: "rent", source: "command" };
  if (inquiry && /\b(unlock|maturity|mature)\b/i.test(text))
    return { intent: "maturity", source: "command" };
  if (inquiry && /\b(balance|spend|spendable|available)\b/i.test(text))
    return { intent: "balance", source: "command" };
}
