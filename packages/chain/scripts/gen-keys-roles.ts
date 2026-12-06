/** Key roles for .env.<network>.keys (docs/ACCOUNTS.md). No side effects: safe to import. */

/** Generated if missing: platform wallets and the brand agent's own keys. */
export const KEY_ROLES = {
  // platform
  DEPLOYER_PRIVATE_KEY: "platform: registry deployer + owner",
  SERVICE_PRIVATE_KEY: "platform: faceprint-service ERC-8004 owner + registry service signer",
  ANON_BOT_PRIVATE_KEY: "platform: anon-bot ERC-8004 owner, no Self",
  MEDIA_ENCRYPTION_KEY: "platform: AES-256 key for reference photos at rest (32 random bytes; not a wallet)",
  // the brand agent's own keys, granted by the user's account
  BRAND_ALTANA_ADMIN_KEY: "the account's Altana wallet admin (wallet = this EOA); kept by the user, never the account EOA",
  BRAND_SESSION_KEY: "agent's Altana session key (scoped, revocable)",
  BRAND_SESSION_KEY_B: "agent's Altana session key B (register: false variant)",
  BRAND_SESSION_KEY_A2: "agent's Altana session key A2 (a revoked key stays in the KeyStore)",
  // Sepolia-only test people (never generated on mainnet)
  CREATOR_TEST_PRIVATE_KEY: "Sepolia test: a second person (creator-test) who licenses a synthetic face",
  BRAND_AGENT_SESSION_KEY: "the brand agent's live Altana session key (grant:session; escrow pays)",
} as const;

/** Supplied by the user, never generated. */
export const USER_KEYS = {
  USER_PRIVATE_KEY: "the user's account: creator (own licences) and brand (owns the agent)",
} as const;

/** Extra user wallets from before the one-account model. Not generated; sweep, then delete. */
export const RETIRED_KEYS = {
  BRAND_AGENT_PRIVATE_KEY: "retired: brand-agent ERC-8004 owner (agent moves to the user's account)",
  SYNTHETIC_CREATOR_KEY: "retired: separate creator wallet (the user's account registers licences)",
} as const;
