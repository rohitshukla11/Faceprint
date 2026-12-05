/**
 * Brand agent (stub). One account type (docs/ACCOUNTS.md): the agent belongs
 * to a user account, the same kind of account that can license its own face.
 * The account owns the agent's ERC-8004 identity and its Altana wallet, and
 * grants the agent only its own keys:
 *   - a Self Agent ID key (linked to the account's human, age 18+),
 *   - an Altana session key (spend cap, contract allowlist, expiry, revocable).
 * The agent never holds the account's key. It pays the render service over
 * x402 or through FaceprintRegistry.pay; every on-chain action goes through
 * @faceprint/chain's tagged sender.
 */
export {};
