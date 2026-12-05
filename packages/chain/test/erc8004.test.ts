import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, pad, type Log } from "viem";
import { caip10, fromDataUri, identityRegistryAbi, registeredAgentId, registrationRecord, toDataUri } from "../src/erc8004.js";

const REG = "0x8004A818BFB912233c491871b3d84c89A494BD9e";
const OWNER = "0x00000000000000000000000000000000000000aa";

describe("erc8004 records", () => {
  it("round-trips a record through a data URI with cross-links", () => {
    const rec = registrationRecord({
      name: "faceprint-service",
      description: "synthetic test",
      services: [{ name: "web", endpoint: "https://example.org" }],
      x402Support: true,
      active: true,
      registrations: [{ agentId: 7, agentRegistry: caip10(11142220, REG) }],
    });
    const uri = toDataUri(rec);
    expect(uri.startsWith("data:application/json;base64,")).toBe(true);
    expect(fromDataUri(uri)).toEqual(rec);
    expect(rec.registrations[0]!.agentRegistry).toBe(`eip155:11142220:${REG}`);
  });

  it("finds the minted agentId for the right owner only", () => {
    const topics = encodeEventTopics({ abi: identityRegistryAbi, eventName: "Registered", args: { agentId: 42n, owner: OWNER } });
    const data = encodeAbiParameters([{ type: "string" }], ["data:x"]);
    const log = { address: REG, topics, data } as unknown as Log;
    expect(registeredAgentId([log], REG, OWNER)).toBe(42n);
    expect(() => registeredAgentId([log], REG, pad("0xbb", { size: 20 }))).toThrow();
    expect(() => registeredAgentId([{ ...log, address: OWNER } as Log], REG, OWNER)).toThrow();
  });
});
