/**
 * A test wallet for Playwright: an EIP-1193 provider injected as window.ethereum
 * whose every request is answered on the Node side with a Sepolia test key from
 * the repo's gitignored .env.celoSepolia.keys. Keys never reach the page, the
 * console or the report (traces and videos are off in playwright.config.ts).
 * Transactions arrive already tagged by tagged.ts in the page; this wallet only
 * signs and broadcasts them, like MetaMask would.
 */
import { existsSync, readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { createPublicClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { celoSepolia } from "viem/chains";

const ROOT = new URL("../../", import.meta.url);
const RPC = process.env.CELO_SEPOLIA_RPC_URL ?? "https://forno.celo-sepolia.celo-testnet.org";

export function testKey(name: string): Hex {
  const file = new URL(".env.celoSepolia.keys", ROOT);
  if (!existsSync(file)) throw new Error("no .env.celoSepolia.keys");
  const line = readFileSync(file, "utf8").split("\n").find((l) => l.startsWith(`${name}=`));
  const k = line?.slice(name.length + 1).trim();
  if (!k || !/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error(`${name} missing`);
  return k as Hex;
}

const rpc = async (method: string, params: unknown[] = []) => {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const b = (await r.json()) as { result?: unknown; error?: { message: string } };
  if (b.error) throw new Error(b.error.message);
  return b.result;
};

export async function injectWallet(page: Page, keyName: string, opts: { altanaAdminKeyName?: string } = {}) {
  const account = privateKeyToAccount(testKey(keyName));
  const pub = createPublicClient({ chain: celoSepolia, transport: http(RPC) });
  const sent: string[] = [];

  await page.exposeFunction("__fpWallet", async (method: string, params: any[] = []) => {
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts":
        return [account.address];
      case "eth_chainId":
        return `0x${celoSepolia.id.toString(16)}`;
      case "net_version":
        return String(celoSepolia.id);
      case "wallet_switchEthereumChain":
      case "wallet_requestPermissions":
        return null;
      case "personal_sign":
        return account.signMessage({ message: { raw: params[0] as Hex } });
      case "eth_signTypedData_v4":
        return account.signTypedData(JSON.parse(params[1]));
      case "eth_sendTransaction": {
        const t = params[0] as { to?: Hex; data?: Hex; value?: Hex; gas?: Hex };
        const req = await pub.prepareTransactionRequest({
          account, chain: celoSepolia, to: t.to, data: t.data, value: t.value ? BigInt(t.value) : undefined, gas: t.gas ? BigInt(t.gas) : undefined,
        });
        const raw = await account.signTransaction(req as never);
        const hash = (await rpc("eth_sendRawTransaction", [raw])) as string;
        sent.push(hash);
        return hash;
      }
      default:
        return rpc(method, params);
    }
  });

  const adminKey = opts.altanaAdminKeyName ? testKey(opts.altanaAdminKeyName) : undefined;
  await page.addInitScript(({ address, chainId, adminKey }) => {
    const listeners: Record<string, ((x: unknown) => void)[]> = {};
    (window as any).ethereum = {
      isMetaMask: true,
      request: ({ method, params }: { method: string; params?: unknown[] }) => (window as any).__fpWallet(method, params ?? []),
      on: (e: string, f: (x: unknown) => void) => { (listeners[e] ??= []).push(f); },
      removeListener: (e: string, f: (x: unknown) => void) => { listeners[e] = (listeners[e] ?? []).filter((g) => g !== f); },
    };
    // the brand's Altana admin key lives in this browser's storage, as the dashboard keeps it
    if (adminKey) localStorage.setItem(`faceprint:altana-admin:${chainId}:${address.toLowerCase()}`, adminKey);
  }, { address: account.address, chainId: celoSepolia.id, adminKey });

  return { address: account.address, sent };
}

/** A tiny synthetic placeholder PNG: a flat colour with a lighter disc. No face, no person. */
export async function placeholderPng(size = 64): Promise<Buffer> {
  const { deflateSync } = await import("node:zlib");
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const disc = (x - size / 2) ** 2 + (y - size * 0.4) ** 2 < (size * 0.22) ** 2;
    const o = y * (size * 3 + 1) + 1 + x * 3;
    raw[o] = disc ? 0xd9 : 0x2a; raw[o + 1] = disc ? 0xe3 : 0x4a; raw[o + 2] = disc ? 0xea : 0x6f;
  }
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = table[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const t = Buffer.from(type); const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([l, t, data, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
