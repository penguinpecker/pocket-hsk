# Pocket

A wallet can hold enough to cover a payment and still leave its owner short on rent. Pocket keeps the next bill liquid, places surplus test USDC into flexible or fixed-term positions, and tells the owner how much they can send today. If a payment would touch the rent reserve, the owner can send less, schedule it for maturity, or explicitly approve using part of the reserve.

**HSK Chain Horizon Hackathon · Seoul | Track 2 — Agent Payments & A2A Settlement**

[Try the wallet](https://hsk-pocket-seoul.vercel.app/) · [Watch the 28-second walkthrough](demo/Pocket-walkthrough.mp4) · [View public HSK receipts](https://hsk-pocket-seoul.vercel.app/onchain) · [Video captions](demo/walkthrough.srt)

## Submission and track requirements

| Organizer requirement | Pocket’s submission |
| --- | --- |
| Original work developed or rebuilt during the event | Built for the Seoul hackathon in December 2026. The payment planner, reserve rules, Solidity wallet, checkout integration and demo are included in this source tree. |
| Build on HSK Chain | Deployed and exercised on **HSK testnet, chain 133**. All 11 setup and payment transactions have public receipts. [Pocket contract](https://testnet-explorer.hskchain.net/address/0xB1BC712b9d854222E7386d31Cb0F90bfdf1A5394) |
| Use HSP for the payment track | Pocket implements the HSP order, wallet authorization, mandate submission and status query. The signed flow passed against a gateway test fixture. Live HSP settlement remains unverified because the organizer’s QA gateway returned HTTP 403. [Checkout implementation](lib/hsp.mjs) |
| Provide a demo video and Git link | [GitHub repository](https://github.com/penguinpecker/pocket-hsk) · [Narrated demo video](demo/Pocket-walkthrough.mp4) |
| Deploy to HSK mainnet if selected for Demo Day or to claim a prize | Mainnet deployment is pending. The published contract and receipts below are on testnet. |

[Organizer’s submission rules](https://luma.com/mwn8lt3q) · [DoraHacks requirements](https://dorahacks.io/hackathon/hskchainseoul/detail#submission-requirements) · [Event Q&A](https://dorahacks.io/hackathon/hskchainseoul/q&a#hackathon-questions-and-answers)

## Try the wallet

The hosted spending desk runs the Solidity contracts in a browser-local EVM. Each visitor gets a separate wallet with demo tokens. The two positions simulate yield with funded reward pools and illustrative rates. [Open the spending desk](https://hsk-pocket-seoul.vercel.app/)

1. Choose **Fund test wallet** with the defaults. Of 1,000 test USDC, Pocket protects 300 for rent, keeps 500 available today and places 200 in a seven-day position.
2. Review **Send 150 to Mina** and confirm. Open the receipt. The rent reserve still holds 300.
3. Review **Send 400 to Mina**. Only about 350 is available immediately without using rent. Choose **Schedule full amount** and reload the page. The payment is still scheduled.
4. Under **Demo controls & settlement**, advance to the rent date, then to term maturity. The landlord receives 300 and Mina’s two payments total 550.

The browser reconciles due payments while the desk is open or when it reopens. On public HSK testnet, settlement requires a transaction after the deadline. Anyone may call the contract’s settlement methods. The testnet wallet provides a button for this. [Open the testnet wallet](https://hsk-pocket-seoul.vercel.app/testnet)

## What settled on HSK Chain

The public run used Pocket’s six-decimal **labUSDC** test token and a **three-minute term** so both scheduling and settlement could be observed in real time. The following five transactions show the payment lifecycle. The complete record also includes the four contract deployments, token mint and deposit approval. [All 11 receipts](https://hsk-pocket-seoul.vercel.app/onchain) · [Machine-readable record](demo/onchain-proof.json)

| Action | Verified result | Explorer block |
| --- | --- | --- |
| Fund Pocket | Deposited 1,000 and protected 300 for rent | [36,533,382](https://testnet-explorer.hskchain.net/tx/0xf9ab5fec95bf21399dc921242d338ed5c8d618b27fa7c7bbcfa67fbb91a8d161) |
| Pay Mina | Transferred 150 immediately | [36,533,384](https://testnet-explorer.hskchain.net/tx/0x491ff881092f3e860525d2d80939aa8808f6e8df6b8c1ba212c48541f2d889d3) |
| Schedule the second payment | Committed 400 while the rent reserve remained 300 | [36,533,386](https://testnet-explorer.hskchain.net/tx/0xb98009c51d18e6f774fdb2882f1200efb70ec406745e8e890326b7e5dc019076) |
| Pay rent | Transferred 300 to the landlord | [36,533,442](https://testnet-explorer.hskchain.net/tx/0xf961063f77bc63b7ef902c73478244a8bf128a0f7ddcbe56dff221c169687af5) |
| Execute at maturity | Transferred 400 to Mina. Final balances were 550 for Mina and 300 for the landlord, with zero left scheduled. | [36,533,474](https://testnet-explorer.hskchain.net/tx/0x7b8b1c97d7993d363560fe9447ceb532494f78f5f327dda3cc41c30e6a4afa5c) |

## How the agent and HSP checkout work

**Spending decision.** The planner compares the two strategies over the same lock period, accounts for fees and available rewards, and allocates only the surplus beyond rent and the immediate spending target. The Solidity wallet enforces the reserve, withdrawal dates and outstanding commitments when a transaction executes. The hosted wallet accepts explicit payment commands. An optional Eve adviser can read balances and preview quotes. The owner signs public testnet payments. [Allocation policy](lib/allocation.mjs) · [Solidity contracts](contracts/Pocket.sol) · [Adviser tools](agent/tools/)

**HSP settlement.** Checkout reads the gateway’s supported chain and token, creates an order from the payment terms, and checks the returned quote against the payer, payee, amount, asset, chain and expiry. The owner draws spendable funds from their Pocket, signs the EIP-3009 authorization and approves submission of the mandate. After a reload, checkout queries the same order and checks the gateway’s team attribution and transaction hash before showing confirmation. A declined signature after the draw leaves the redeemed funds in the owner’s wallet. Live checkout requires gateway access and a payer funded in its supported QA token. [Open HSP checkout](https://hsk-pocket-seoul.vercel.app/hsp) · [Signed integration test](tests/hsp.test.mjs) · [Organizer’s payment guide](https://dorahacks.io/hackathon/hskchainseoul/agentic-payment-guide)

## Run and verify

**Verify the public run.** From the repository root, use Node.js 24 LTS and npm (the core wallet also runs on Node.js 22). The verifier reads the HSK RPC and block explorer, checks contract events and compares balances at the recorded blocks. It requires no signing key or gas.

```sh
npm ci
node scripts/compile.mjs
npm run verify:hsk
```

**Run the local wallet.** Install Foundry with `anvil` on your PATH. After installing dependencies, run `npm start` and open [the local spending desk](http://127.0.0.1:4817). It uses unlocked test accounts on loopback and persists state in `.runtime/desk-v1`.

| Command | Coverage |
| --- | --- |
| `npm test` | Contract, payment policy and signed HSP fixture tests |
| `npm run typecheck` | TypeScript checks |
| `npm run test:browser` | Spending desk, reserve conflicts, receipts and restart recovery. Requires Chrome. |
| `npm run test:wallet` | Browser wallet signing, direct transfers and HSP fixture checkout. Requires Chrome. |
| `npm run test:fork` | Local execution on a fork of public HSK testnet. Requires RPC access. |

## Repository map

| Location | Contents |
| --- | --- |
| [contracts/](contracts/) | Pocket wallet, demo token, yield positions and test authorization harness |
| [lib/](lib/) | Allocation, payment quotes, wallet operations, command interpretation and HSP order handling |
| [web/](web/) and [hosting/](hosting/) | Spending desk, testnet wallet, receipt pages and hosted checkout |
| [agent/](agent/) and [native/](native/) | Optional Eve adviser and macOS on-device instruction interpreter |
| [tests/](tests/) and [scripts/](scripts/) | Contract and checkout tests, local server, browser checks, build tools and public receipt verifier |
| [demo/](demo/) | Walkthrough, captions, submission summary and onchain transaction record |

For Vercel, `npm run build:site` prepares the wallet in `release/vercel-site/`. The hosted HSP order journal uses a private Vercel Blob store through `BLOB_READ_WRITE_TOKEN`.
