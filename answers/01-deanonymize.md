# Part 1: Deanonymize Me — Answers

## On-chain answers (Scenario Set 1)
- **Ex 1 (Funding link):** `0xfc829b91a679edcf1d96fbb2921985453d6f64d4`
- **Ex 2 (Amount fingerprint):** `0x3e13a6b8328380e276e0e9a7c471dd3183367cd8`
- **Ex 3 (Timing correlation):** `0x45e84ec03c2ec819128bcf43dd566ead4a3f1084`
- **Ex 4 (Gas funder):** `0x4eb3835b9a14ebbb479cacf986b4fb9f7a5c0f1a`
- **Ex 5 (Clustering):** `0xD52D1A330eA7De94c379Fad6BbfF56Dd38BD811d`

## Theory Questions

1. **Single change to defeat Exercise 2:** Enforce a **fixed denomination** (every deposit and withdrawal must be the exact same amount, like `FixedMixer`), which removes amount fingerprinting.
2. **Exercise 3 (one-in-ten):** The user would have needed to wait for **9 other pending deposits** (10 total including theirs). That total (10) is called the **anonymity set**.
3. **Exercise 4 (gas without linking):** Use a **relayer** — an independent third party pays the gas to submit the withdrawal transaction and deducts a small fee directly from the withdrawn funds, so the fresh address never needs prior ETH funding.
4. **Removing trust in the operator's honesty and discretion:**
   - **Non-custodial smart contract:** Funds are held and released strictly by contract logic rather than an operator, preventing theft or censorship.
   - **Zero-knowledge proofs + nullifiers:** Users prove on-chain that they know the secret behind a valid deposit in the pool without revealing *which* deposit it is (breaking linkability even for the contract author), while a public nullifier prevents double-spending.
5. **Heuristics that still apply to Bitcoin:** All of them apply to Bitcoin because its ledger is transparent (funding links, amount correlation, timing correlation, behavioural fingerprints like script types/fee rates, and common-ownership clustering — notably via the **common-input-ownership heuristic** when multiple UTXOs are spent together in one transaction, as well as change-output detection).
