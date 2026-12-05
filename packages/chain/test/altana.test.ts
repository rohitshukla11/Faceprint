import { describe, expect, it } from "vitest";
import { toFunctionSelector } from "viem";
import { APPROVE_SIGNATURE, PAY_SIGNATURE, altanaClient, faceprintSessionPermissions } from "../src/altana.js";
import { AttributionError } from "../src/tagged.js";
import { faceprintRegistryAbi } from "../src/registry.js";

const REGISTRY = "0x00000000000000000000000000000000000000Aa";
const USDC = "0x01C5C0122039549AD1493B8220cABEdD739BC44E";

describe("altana session permissions", () => {
  it("allows exactly token.approve and registry.pay, capped", () => {
    const p = faceprintSessionPermissions({ registry: REGISTRY, token: USDC, capAtomic: 50_000n, period: "day" });
    expect(p.calls).toEqual([
      { to: USDC, signature: APPROVE_SIGNATURE },
      { to: REGISTRY, signature: PAY_SIGNATURE },
    ]);
    expect(p.spend).toEqual([{ token: USDC, limit: 50_000n, period: "day" }]);
  });
  it("pay signature matches the registry ABI", () => {
    const pay = faceprintRegistryAbi.find((x) => x.type === "function" && x.name === "pay")!;
    expect(toFunctionSelector(PAY_SIGNATURE)).toBe(toFunctionSelector(pay));
  });
  it("rejects a non-positive cap", () => {
    expect(() => faceprintSessionPermissions({ registry: REGISTRY, token: USDC, capAtomic: 0n, period: "day" })).toThrow();
  });
  it("refuses to build a client without ATTRIBUTION_CODE (no untagged intents)", () => {
    expect(() => altanaClient("celoSepolia", {})).toThrow(AttributionError);
    expect(() => altanaClient("celoSepolia", { ATTRIBUTION_CODE: "faceprint_test" })).not.toThrow();
  });
});
