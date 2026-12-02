import { defineTool } from "eve/tools";
import { z } from "zod";
export default defineTool({
  description:
    "Preview a payment to a contact or address. Read-only. Output money amounts in millionths of USDC.",
  inputSchema: z.object({ to: z.string(), amount: z.string() }),
  async execute(input) {
    const base = "http://127.0.0.1:4817";
    const state = await (await fetch(base + "/api/state")).json();
    const response = await fetch(base + "/api/quote", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Pocket-Session": state.session,
      },
      body: JSON.stringify(input),
    });
    return await response.json();
  },
});
