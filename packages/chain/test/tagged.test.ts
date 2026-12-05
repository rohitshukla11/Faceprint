import { describe, expect, it, vi } from "vitest";
import { fromDataSuffix, toDataSuffix } from "@celo/attribution-tags";
import { encodeFunctionData, parseAbi, type Hash, type Hex } from "viem";
import {
  AttributionError,
  deployTagged,
  getAttributionCode,
  sendTagged,
  sendTaggedCalls,
  sendTaggedUserOperation,
  tagCalls,
  tagData,
  verifyTagged,
  writeTagged,
} from "../src/tagged.js";

const CODE = "faceprint_test";
const env = { ATTRIBUTION_CODE: CODE };
const TO = "0x00000000000000000000000000000000000000aa" as const;
const HASH = `0x${"11".repeat(32)}` as Hash;
const SEPOLIA = { id: 11142220 };
const MAINNET = { id: 42220 };

function mockWallet(chain = SEPOLIA) {
  const sendTransaction = vi.fn(async (_args: Record<string, unknown>) => HASH);
  return { chain, sendTransaction };
}
const sentData = (w: ReturnType<typeof mockWallet>) => w.sendTransaction.mock.calls[0]![0].data as Hex;

describe("getAttributionCode", () => {
  it("throws when ATTRIBUTION_CODE is unset or blank", () => {
    expect(() => getAttributionCode({})).toThrow(AttributionError);
    expect(() => getAttributionCode({ ATTRIBUTION_CODE: "  " })).toThrow(/unset/);
  });
  it("throws on a malformed code", () => {
    expect(() => getAttributionCode({ ATTRIBUTION_CODE: "Not Valid" })).toThrow(/not a valid/);
  });
  it("returns a valid code", () => {
    expect(getAttributionCode(env)).toBe(CODE);
  });
});

describe("tagData", () => {
  it("appends a suffix that fromDataSuffix decodes, keeping the calldata prefix", () => {
    const tagged = tagData("0xdeadbeef", { env });
    expect(tagged.startsWith("0xdeadbeef")).toBe(true);
    expect(tagged.endsWith(toDataSuffix(CODE).slice(2))).toBe(true);
    expect(fromDataSuffix(tagged)).toEqual({ codes: [CODE], schemaId: 0 });
  });
  it("tags empty calldata (plain transfers)", () => {
    expect(fromDataSuffix(tagData(undefined, { env }))?.codes).toEqual([CODE]);
  });
  it("is idempotent for our own code", () => {
    const once = tagData("0x1234", { env });
    expect(tagData(once, { env })).toBe(once);
  });
  it("refuses without a code", () => {
    expect(() => tagData("0x", { env: {} })).toThrow(AttributionError);
  });
});

describe("sendTagged", () => {
  it("sends calldata with the suffix", async () => {
    const w = mockWallet();
    await expect(sendTagged(w, { to: TO, data: "0xabcd" }, { env })).resolves.toBe(HASH);
    expect(fromDataSuffix(sentData(w))?.codes).toEqual([CODE]);
    expect(w.sendTransaction.mock.calls[0]![0].to).toBe(TO);
  });
  it("sends nothing when ATTRIBUTION_CODE is unset", async () => {
    const w = mockWallet();
    await expect(sendTagged(w, { to: TO }, { env: {} })).rejects.toThrow(AttributionError);
    expect(w.sendTransaction).not.toHaveBeenCalled();
  });
  it("blocks Celo mainnet unless FACEPRINT_MAINNET=confirm", async () => {
    const w = mockWallet(MAINNET);
    await expect(sendTagged(w, { to: TO }, { env })).rejects.toThrow(/mainnet/);
    expect(w.sendTransaction).not.toHaveBeenCalled();
    await sendTagged(w, { to: TO }, { env: { ...env, FACEPRINT_MAINNET: "confirm" } });
    expect(w.sendTransaction).toHaveBeenCalledOnce();
  });
});

describe("writeTagged / deployTagged", () => {
  const abi = parseAbi(["function revoke(uint256 licenceId)", "constructor(address owner)"]);
  it("encodes the call then tags it", async () => {
    const w = mockWallet();
    await writeTagged(w, { address: TO, abi, functionName: "revoke", args: [7n] }, { env });
    const plain = encodeFunctionData({ abi, functionName: "revoke", args: [7n] });
    const data = sentData(w);
    expect(data.startsWith(plain)).toBe(true);
    expect(fromDataSuffix(data)?.codes).toEqual([CODE]);
  });
  it("tags a deployment (no `to`)", async () => {
    const w = mockWallet();
    await deployTagged(w, { abi, bytecode: "0x6080", args: [TO] }, { env });
    const args = w.sendTransaction.mock.calls[0]![0];
    expect(args.to).toBeUndefined();
    expect((args.data as Hex).startsWith("0x6080")).toBe(true);
    expect(fromDataSuffix(args.data as Hex)?.codes).toEqual([CODE]);
  });
});

describe("batches and user operations", () => {
  const calls = [{ to: TO, data: "0x01" as Hex }, { to: TO, value: 1n }];
  it("tags every call", () => {
    for (const c of tagCalls(calls, { env })) expect(fromDataSuffix(c.data!)?.codes).toEqual([CODE]);
  });
  it("rejects an empty batch", () => {
    expect(() => tagCalls([], { env })).toThrow();
  });
  it("sendTaggedCalls and sendTaggedUserOperation pass tagged calls", async () => {
    const sendCalls = vi.fn(async (_a: Record<string, unknown>) => ({ id: "x" }));
    const sendUserOperation = vi.fn(async (_a: Record<string, unknown>) => HASH);
    await sendTaggedCalls({ chain: SEPOLIA, sendCalls }, { calls }, { env });
    await sendTaggedUserOperation({ chain: SEPOLIA, sendUserOperation }, { calls }, { env });
    for (const fn of [sendCalls, sendUserOperation]) {
      const sent = fn.mock.calls[0]![0].calls as { data: Hex }[];
      expect(sent.every((c) => fromDataSuffix(c.data)?.codes[0] === CODE)).toBe(true);
    }
  });
  it("sends no batch without a code", async () => {
    const sendCalls = vi.fn(async () => ({}));
    await expect(sendTaggedCalls({ sendCalls }, { calls }, { env: {} })).rejects.toThrow(AttributionError);
    expect(sendCalls).not.toHaveBeenCalled();
  });
});

describe("verifyTagged", () => {
  const clientWith = (input: Hex) => ({ getTransaction: async () => ({ input, to: TO }) });
  it("recognises our code", async () => {
    const v = await verifyTagged(clientWith(tagData("0xabcd", { env })), HASH, { env });
    expect(v.ours).toBe(true);
    expect(v.decoded?.codes).toEqual([CODE]);
  });
  it("reports untagged and foreign-tagged txs as not ours", async () => {
    expect((await verifyTagged(clientWith("0xabcd"), HASH, { env })).ours).toBe(false);
    const foreign = tagData("0xabcd", { code: "someone_else" });
    const v = await verifyTagged(clientWith(foreign), HASH, { env });
    expect(v.ours).toBe(false);
    expect(v.decoded?.codes).toEqual(["someone_else"]);
  });
});
