import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import solc from "solc";
const content = readFileSync("contracts/Pocket.sol", "utf8");
const result = JSON.parse(
  solc.compile(
    JSON.stringify({
      language: "Solidity",
      sources: {
        "Pocket.sol": { content },
        "AuthorizationHarness.sol": {
          content: readFileSync("contracts/AuthorizationHarness.sol", "utf8"),
        },
      },
      settings: {
        optimizer: { enabled: true, runs: 200 },
        evmVersion: "paris",
        outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } },
      },
    }),
  ),
);
for (const issue of result.errors ?? []) {
  if (issue.severity === "error") throw Error(issue.formattedMessage);
}
mkdirSync("build", { recursive: true });
writeFileSync(
  "build/contracts.json",
  JSON.stringify({
    ...result.contracts["Pocket.sol"],
    ...result.contracts["AuthorizationHarness.sol"],
  }),
);
