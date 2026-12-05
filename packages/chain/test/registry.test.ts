import { readFileSync } from "node:fs";
import { type AbiEvent, type AbiFunction, toEventSignature, toFunctionSignature } from "viem";
import { describe, expect, it } from "vitest";
import { faceprintRegistryAbi } from "../src/registry.js";

// The hand-written ABI must match what forge compiled (run `forge build` first).
const artifact = JSON.parse(
  readFileSync(new URL("../../../contracts/out/FaceprintRegistry.sol/FaceprintRegistry.json", import.meta.url), "utf8"),
) as { abi: (AbiFunction | AbiEvent)[] };

const sigs = (abi: readonly unknown[]) =>
  new Set(
    (abi as (AbiFunction | AbiEvent)[]).flatMap((x) =>
      x.type === "function" ? [toFunctionSignature(x)] : x.type === "event" ? [toEventSignature(x)] : [],
    ),
  );

describe("faceprintRegistryAbi", () => {
  const compiled = sigs(artifact.abi);
  for (const sig of sigs(faceprintRegistryAbi)) {
    it(`matches the compiled contract: ${sig}`, () => expect(compiled.has(sig)).toBe(true));
  }

  it("getJob and getReceipt return the struct fields in compiled order, selfPaid included", () => {
    for (const name of ["getJob", "getReceipt"]) {
      const ours = faceprintRegistryAbi.find((x) => x.type === "function" && x.name === name) as AbiFunction;
      const theirs = artifact.abi.find((x) => x.type === "function" && x.name === name) as AbiFunction;
      const fields = (f: AbiFunction) =>
        (f.outputs[0] as unknown as { components: readonly { name?: string; type: string }[] }).components.map((c) => `${c.type} ${c.name}`);
      expect(fields(ours)).toEqual(fields(theirs));
      expect(fields(ours).some((f) => f === "bool selfPaid")).toBe(true);
    }
  });
});
