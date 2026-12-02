import { existsSync, mkdirSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
const source = "native/PaymentIntent.swift",
  binary = "build/pocket-intent";
if (
  process.platform === "darwin" &&
  (!existsSync(binary) || statSync(binary).mtimeMs < statSync(source).mtimeMs)
) {
  mkdirSync("build", { recursive: true });
  const result = spawnSync(
    "swiftc",
    ["-parse-as-library", "-O", source, "-o", binary],
    { encoding: "utf8" },
  );
  if (result.status !== 0)
    console.warn(
      "Optional on-device interpreter unavailable; standard commands remain available.",
    );
}
