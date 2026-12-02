# Pocket

[Try the deployed wallet](https://hsk-pocket-seoul.vercel.app)

**Track** — Agent Payments & A2A Settlement

Pocket is a consumer wallet that invests idle test USDC while protecting upcoming bills. Its payment agent checks what the owner can actually spend, selects an available withdrawal source, and offers alternatives when a payment would use protected funds.

A user deposits 1,000 USDC and reserves 300 for Friday's rent. The wallet keeps 500 in a flexible position and places 200 in a seven-day position. Mina receives a first payment of 150. When a second request for 400 arrives, the owner can send the available portion, approve a smaller rent reserve, or schedule the full payment for maturity. The demo follows the scheduled path. The landlord receives 300 and Mina receives a total of 550.

Pocket enforces reserves, withdrawal dates, payment uniqueness and existing commitments in Solidity. Its spending decisions use balances and strategy terms. An optional Eve adviser can read the wallet and preview payments. Signing stays with the owner on public testnets.

The HSP checkout discovers the QA configuration, validates the EIP-3009 authorization against the requested payment, and resumes the same order after an uncertain submission. The full flow was exercised with a browser wallet and a gateway fixture. The hosted HSP endpoint returned HTTP 403 from the development network. The public HSP payment remains unverified.

**Public evidence** — On HSK testnet (chain 133), Pocket received 1,000 labUSDC, sent 150 to Mina, reserved 300 for rent and scheduled a second payment of 400. This run used a three-minute term. Separate transactions paid the landlord and settled the scheduled payment. After settlement at block 36,533,474, Mina held 550 labUSDC and the landlord held 300. [View the contract and individual receipts](https://hsk-pocket-seoul.vercel.app/onchain).

The narrated walkthrough shows the seven-day local demo.
