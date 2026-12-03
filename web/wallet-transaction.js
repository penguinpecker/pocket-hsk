// Position values accrue between simulation and mining, which can change the payout's gas cost.
export async function mine(method, ...args) {
  const estimate = await method.estimateGas(...args);
  const gasLimit = estimate + estimate / 4n;
  const transaction = await method(...args, { gasLimit });
  return transaction.wait();
}
