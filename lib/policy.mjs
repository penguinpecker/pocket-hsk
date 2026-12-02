import { parseUnits, getAddress } from "ethers";
export const UNIT = 1_000_000n;
export function amount(value, allowZero = false) {
  if (typeof value !== "string" || !/^\d{1,12}(\.\d{1,6})?$/.test(value))
    throw Error("Enter a USDC amount with up to six decimals.");
  const n = parseUnits(value, 6);
  if (!allowZero && n === 0n) throw Error("Amount must be positive.");
  return n;
}
export { allocation } from "./allocation.mjs";
export function recipient(value, contacts) {
  const match = Object.entries(contacts).find(
    ([name]) => name.toLowerCase() === String(value).trim().toLowerCase(),
  );
  try {
    const addr = getAddress(match ? match[1] : String(value).trim());
    if (BigInt(addr) === 0n) throw Error();
    return addr;
  } catch {
    throw Error("Choose a contact or enter a valid recipient address.");
  }
}
export function quote(state, n) {
  const available = BigInt(state.available),
    reserve = BigInt(state.reserve),
    total = BigInt(state.total),
    committed = BigInt(state.scheduled);
  const short = n > available ? n - available : 0n;
  return {
    amount: n,
    available,
    short,
    canSend: short === 0n,
    canOverride: short > 0n && short <= reserve && n <= total - committed,
    canSchedule:
      short > 0n &&
      n <= total - reserve - committed &&
      state.now < state.unlock,
    canPart: short > 0n && available > 0n,
  };
}
