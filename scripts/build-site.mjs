import { mkdir, copyFile, writeFile, readFile } from "node:fs/promises";
import { build } from "esbuild";

const stage = "release/vercel-site", pub = stage + "/public";
await Promise.all([mkdir(pub, { recursive: true }), mkdir(stage + "/api", { recursive: true })]);
for (const file of ["wallet-transaction.js", "onchain.html", "onchain.js", "app.js", "hsp.html", "hsp.js", "index.html", "style.css", "testnet.html", "testnet.js"]) await copyFile("web/" + file, pub + "/" + file);
for (const [src, dest] of [["demo/onchain-proof.json","onchain-proof.json"],["lib/allocation.mjs","allocation.js"],["build/contracts.json","contracts.json"],
  ["node_modules/ethers/dist/ethers.umd.min.js","ethers.js"],["hosting/receipt.html","receipt.html"],["hosting/receipt.js","receipt.js"]])
  await copyFile(src, pub + "/" + dest);
await build({ entryPoints: ["hosting/desk-api.js"], outfile: pub + "/desk-api.js", bundle: true, minify: true, format: "esm", platform: "browser", target: "es2022" });
await build({ entryPoints: ["hosting/gateway.mjs"], outfile: stage + "/api/gateway.mjs", bundle: true, packages: "external", format: "esm", platform: "node" });
const root = JSON.parse(await readFile("package.json"));
const lock = JSON.parse(await readFile("package-lock.json"));
const dependencies = Object.fromEntries(["ethers","@vercel/blob","@modelcontextprotocol/sdk"].map(name => [name, lock.packages["node_modules/" + name].version]));
await writeFile(stage + "/package.json", JSON.stringify({ name: root.name + "-site", private: true, type: "module", dependencies, engines: { node: "22.x" } }, null, 2));
await writeFile(stage + "/vercel.json", JSON.stringify({ cleanUrls: true, outputDirectory: "public", framework: null,
  functions: { "api/gateway.mjs": { maxDuration: 60 } }, rewrites: [
    { source: "/api/state", destination: "/api/gateway?step=session" },
    { source: "/api/hsp/:step", destination: "/api/gateway?step=:step" }
  ], headers: [{ source: "/(.*)", headers: [{key:"X-Content-Type-Options",value:"nosniff"},{key:"Referrer-Policy",value:"same-origin"},{key:"X-Frame-Options",value:"DENY"}] }] }, null, 2));
await writeFile(stage + "/.vercelignore", ".env*\n.vercel\nnode_modules\n");
