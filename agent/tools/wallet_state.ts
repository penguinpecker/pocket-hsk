import { defineTool } from "eve/tools";
import { z } from "zod";
export default defineTool({
  description:
    "Read the local demo wallet. Currency values are millionths of one USDC.",
  inputSchema: z.object({}),
  async execute() {
    const response = await fetch("http://127.0.0.1:4817/api/state");
    if (!response.ok) throw Error("Wallet unavailable");
    const s = await response.json();
    return {
      total: s.total,
      spendable: s.available,
      protected: s.reserve,
      scheduled: s.scheduled,
      unlock: s.unlock,
      billDue: s.billDue,
      network: s.network,
    };
  },
});
