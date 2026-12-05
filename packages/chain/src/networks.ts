/**
 * Per-network constants. Amounts are always token atomic units (bigint):
 * no "$0.01" shorthand anywhere (the Celo facilitator rejects it).
 * Sources and dates: docs/RESEARCH.md.
 */
import type { Address } from "viem";
import type { ChainName } from "./chains.js";

export interface PaymentToken {
  address: Address;
  symbol: string;
  decimals: number;
  /** EIP-712 domain for EIP-3009 (x402 `extra`). */
  eip712: { name: string; version: string };
}

export interface NetworkConfig {
  chainId: number;
  explorer: string;
  /** x402 payment token for this network: USDC on Sepolia, USDT on mainnet. */
  token: PaymentToken;
  x402Facilitator: string;
  erc8004: { identity: Address; reputation: Address };
  self: { network: "mainnet" | "testnet"; registry: Address };
}

export const NETWORKS: Record<ChainName, NetworkConfig> = {
  celoSepolia: {
    chainId: 11142220,
    explorer: "https://celo-sepolia.blockscout.com",
    token: {
      address: "0x01C5C0122039549AD1493B8220cABEdD739BC44E",
      symbol: "USDC",
      decimals: 6,
      eip712: { name: "USDC", version: "2" },
    },
    x402Facilitator: "https://api.x402.sepolia.celo.org",
    erc8004: {
      identity: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
      reputation: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
    },
    self: { network: "testnet", registry: "0x043DaCac8b0771DD5b444bCC88f2f8BBDBEdd379" },
  },
  celo: {
    chainId: 42220,
    explorer: "https://celo.blockscout.com",
    token: {
      address: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
      symbol: "USDT",
      decimals: 6,
      eip712: { name: "Tether USD", version: "1" },
    },
    x402Facilitator: "https://api.x402.celo.org",
    erc8004: {
      identity: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
      reputation: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
    },
    self: { network: "mainnet", registry: "0xaC3DF9ABf80d0F5c020C06B04Cced27763355944" },
  },
};

/** Parse a decimal string ("0.02") into atomic units, exactly. Throws on excess precision. */
export function toAtomic(amount: string, decimals: number): bigint {
  if (!/^\d+(\.\d+)?$/.test(amount)) throw new Error(`not a decimal amount: ${amount}`);
  const [whole, frac = ""] = amount.split(".");
  if (frac.length > decimals) throw new Error(`${amount} has more than ${decimals} decimals`);
  return BigInt(whole! + frac.padEnd(decimals, "0"));
}
