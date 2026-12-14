# Stellar Agent Pay

Agent wallet with on-chain spending limits + x402 payments + a payments dashboard.
Entry for Stellar Hacks: Full Orbit (DoraHacks), Dec 2026. All code written during the hackathon window.

## Concept
1. **Operator** creates a smart account and delegates a scoped slice to an agent key:
   one SEP-41 token (USDC), a rolling 24h spending limit enforced ON-CHAIN
   (OpenZeppelin spending-limit policy, `SpendingLimitExceeded`), nothing else.
2. **Agent** pays x402-protected APIs per request (USDC, Stellar testnet) with its own key — it never holds the wallet's authority.
3. **Dashboard** indexes the agent's payments: daily spend, remaining budget, recipients, tx links.

## Status
- [x] POC: agent wallet funded on Stellar testnet
- [ ] POC: first x402 payment (in progress)
- [ ] Smart account delegation + spending-limit policy
- [ ] Guardrail demo (overspend refused on-chain)
- [ ] Payments dashboard

## Run
```
npm install
node poc-x402.mjs   # needs Node 22+
```
Wallets are testnet-only and funded via friendbot. No real funds involved.

## Status (15 Des)
- x402 E2E GREEN: server-demo.mjs (resource + facilitator) + client-demo.mjs; settle tx 80e311ecd620dcb7e448329e190ffcbaf73712415123e991bcf21d6fce72a991
