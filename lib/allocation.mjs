export function allocation(deposit, reserve, instant, days, offers) {
  if (!Number.isInteger(days) || days < 1 || days > 365)
    throw Error("Choose a bill date within 365 days.");
  if (reserve + instant > deposit)
    throw Error(
      "Deposit must cover the bill and your immediate spending target.",
    );
  const surplus = deposit - reserve - instant;
  if (!offers) throw Error("Strategy quotes are required.");
  // Compare net returns over the same lock period, limited to available reward funding.
  const net = (rate, budget, fee) => {
    const gross =
      (surplus * BigInt(rate) * BigInt(offers.lockSeconds)) /
      (365n * 86400n * 10000n);
    return (gross < BigInt(budget) ? gross : BigInt(budget)) - BigInt(fee);
  };
  const flexibleReturn = net(offers.flexBps, offers.flexBudget, offers.flexFee);
  const termReturn = net(offers.termBps, offers.termBudget, offers.termFee);
  const term = termReturn > flexibleReturn ? surplus : 0n;
  return { reserve, flex: deposit - reserve - term, term };
}

export function billSchedule(selection, now) {
  if (selection !== "friday") {
    const days = Number(selection);
    if (!Number.isInteger(days) || days < 1 || days > 365)
      throw Error("Choose a valid rent deadline.");
    return { days, due: now + days * 86400 };
  }
  const day = new Date(now * 1000).getUTCDay();
  let due =
    Math.floor(now / 86400) * 86400 + ((5 - day + 7) % 7) * 86400 + 9 * 3600;
  if (due <= now) due += 7 * 86400;
  return { days: Math.ceil((due - now) / 86400), due };
}
