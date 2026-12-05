import { describe, expect, it } from "vitest";
import { NETWORKS, toAtomic } from "../src/networks.js";

describe("networks", () => {
  it("pays in USDC on Sepolia and USDT on mainnet, 6 decimals", () => {
    expect(NETWORKS.celoSepolia.token.symbol).toBe("USDC");
    expect(NETWORKS.celo.token.symbol).toBe("USDT");
    expect(NETWORKS.celoSepolia.token.decimals).toBe(6);
    expect(NETWORKS.celo.token.decimals).toBe(6);
  });
  it("converts decimal strings to atomic units exactly", () => {
    expect(toAtomic("0.02", 6)).toBe(20_000n);
    expect(toAtomic("0.05", 6)).toBe(50_000n);
    expect(toAtomic("1", 6)).toBe(1_000_000n);
    expect(() => toAtomic("0.0000001", 6)).toThrow(/decimals/);
    expect(() => toAtomic("$0.01", 6)).toThrow(/not a decimal/);
  });
});
