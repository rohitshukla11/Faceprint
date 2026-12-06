/**
 * Read-only views of the chain for the dashboard: a creator's licences and
 * earnings, receipts by payer, receipt lookup by tx hash or renderHash, Self
 * registration status, ERC-8004 identity, and an Altana session's spend today.
 * Everything here is public chain data; nothing is signed or sent.
 */
import { faceprintRegistryAbi, FORMAT, identityRegistryAbi, loadDoNotList, NETWORKS, verifyTagged, videoTermsOf, type ChainName, type VideoTerms } from "@faceprint/chain";
import { keyHashForSessionOrKey, spendInfosAbi } from "@faceprint/chain/altana";
import { erc20Abi, pad, parseAbi, parseEventLogs, type Address, type Hash, type Hex, type PublicClient } from "viem";

const selfRegistryAbi = parseAbi([
  "function isVerifiedAgent(bytes32 agentPubKey) view returns (bool)",
  "function getAgentId(bytes32 agentPubKey) view returns (uint256)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getHumanNullifier(uint256 agentId) view returns (uint256)",
  "function getAgentsForNullifier(uint256 nullifier) view returns (uint256[])",
]);
const FORMAT_NAME = Object.fromEntries(Object.entries(FORMAT).map(([k, v]) => [v, k])) as Record<number, string>;
const eq = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export type LicenceRow = {
  id: string; creator: Address; pricePerRender: string; renderCap: number; renderCount: number; formats: string[];
  expiry: number; revoked: boolean; doNotListURI: string; registerTx: Hash; earnedAtomic: string; renders: number;
  /** video terms from the licence data document (verified against its on-chain hash); absent if unreadable */
  video?: VideoTerms;
  /** the do-not list (categories and extra words), from the same hash-checked document */
  doNotList?: { categories: string[]; keywords: string[] };
};
export type ReceiptRow = {
  receiptId: string; licenceId: string; payer: Address; amount: string; format: string; renderHash: Hex; promptHash: Hex;
  jobId: Hex; selfPaid: boolean; txHash: Hash; blockNumber: string; creator?: Address; scheme: "escrow" | "exact";
};

export interface Ledger {
  licencesOf(creator: Address): Promise<LicenceRow[]>;
  receiptsByPayers(payers: Address[]): Promise<ReceiptRow[]>;
  /** every receipt on the registry (a brand's linked agents are found among them) */
  allReceipts(): Promise<ReceiptRow[]>;
  lookup(q: Hex): Promise<{ receipt: ReceiptRow; tagged: boolean; explorer: string } | undefined>;
  /** owner: the human's wallet that holds the Self Agent ID NFT (linked mode) */
  selfStatus(agentAddress: Address): Promise<{ verified: boolean; selfAgentId?: string; owner?: Address }>;
  erc8004(agentId: bigint): Promise<{ owner?: Address; wallet?: Address }>;
  /** Self Agent IDs of the same human as agentId, each with the wallet holding its NFT */
  selfSiblings(agentId: bigint): Promise<{ agentId: string; owner?: Address }[]>;
  /** CELO and payment-token balances (public reads) */
  balances(address: Address): Promise<{ celo: string; token: string }>;
  /** a mined transaction's status and block time */
  txTime(hash: Hex): Promise<{ ok: boolean; at: string } | undefined>;
  sessionSpendToday(wallet: Address, sessionPublicKey: Hex, token: Address): Promise<{ limit: string; spent: string } | undefined>;
}

export class ChainLedger implements Ledger {
  constructor(
    private readonly chain: ChainName,
    private readonly pub: PublicClient,
    private readonly registry: Address,
    private readonly fromBlock: bigint,
    private readonly selfPub: PublicClient,
    private readonly selfChain: ChainName,
  ) {}

  /** getLogs over the registry's lifetime, split into ranges if the RPC refuses a wide one */
  private async logs(event: string, args: Record<string, unknown>) {
    const abiEvent = faceprintRegistryAbi.find((x) => x.type === "event" && x.name === event) as never;
    const latest = await this.pub.getBlockNumber();
    const out: Awaited<ReturnType<PublicClient["getLogs"]>> = [];
    let step = latest - this.fromBlock + 1n;
    for (let from = this.fromBlock; from <= latest;) {
      const to = from + step - 1n > latest ? latest : from + step - 1n;
      try {
        out.push(...(await this.pub.getLogs({ address: this.registry, event: abiEvent, args: args as never, fromBlock: from, toBlock: to })));
        from = to + 1n;
      } catch (e) {
        if (step <= 1000n) throw e;
        step = step / 4n;
      }
    }
    return out as unknown as { args: Record<string, any>; transactionHash: Hash; blockNumber: bigint }[];
  }

  private row(l: { args: Record<string, any>; transactionHash: Hash; blockNumber: bigint }): ReceiptRow {
    const a = l.args;
    return {
      receiptId: a.receiptId.toString(), licenceId: a.licenceId.toString(), payer: a.payer, amount: a.amount.toString(),
      format: FORMAT_NAME[Number(a.format)] ?? String(a.format), renderHash: a.renderHash, promptHash: a.promptHash, jobId: a.jobId,
      selfPaid: a.selfPaid, txHash: l.transactionHash, blockNumber: l.blockNumber.toString(),
      scheme: /^0x0{64}$/.test(a.jobId) ? "exact" : "escrow",
    };
  }

  async licencesOf(creator: Address): Promise<LicenceRow[]> {
    const regs = await this.logs("LicenceRegistered", { creator });
    if (!regs.length) return [];
    const ids = regs.map((r) => r.args.licenceId as bigint);
    const settled = await this.logs("RenderSettled", { licenceId: ids });
    return Promise.all(regs.map(async (r) => {
      const id = r.args.licenceId as bigint;
      const l = await this.pub.readContract({ address: this.registry, abi: faceprintRegistryAbi, functionName: "getLicence", args: [id] });
      const mine = settled.filter((s) => s.args.licenceId === id);
      const doc = await loadDoNotList(l.doNotListURI, l.doNotListHash).catch(() => undefined);
      const video = doc && videoTermsOf(doc);
      return {
        id: id.toString(), creator: l.creator, pricePerRender: l.pricePerRender.toString(), renderCap: Number(l.renderCap), renderCount: Number(l.renderCount),
        formats: Object.entries(FORMAT).filter(([, bit]) => (Number(l.formats) & bit) !== 0).map(([n]) => n),
        expiry: Number(l.expiry), revoked: l.revoked, doNotListURI: l.doNotListURI, registerTx: r.transactionHash,
        earnedAtomic: mine.reduce((s, x) => s + (x.args.amount as bigint), 0n).toString(), renders: mine.length,
        ...(video ? { video } : {}),
        ...(doc ? { doNotList: { categories: doc.categories, keywords: doc.keywords } } : {}),
      };
    })).then((rows) => rows.sort((a, b) => Number(b.id) - Number(a.id)));
  }

  async receiptsByPayers(payers: Address[]): Promise<ReceiptRow[]> {
    if (!payers.length) return [];
    return this.withCreators((await this.logs("RenderSettled", { payer: payers })).map((l) => this.row(l)));
  }

  async allReceipts(): Promise<ReceiptRow[]> {
    return this.withCreators((await this.logs("RenderSettled", {})).map((l) => this.row(l)));
  }

  private async withCreators(rows: ReceiptRow[]): Promise<ReceiptRow[]> {
    const creators = new Map<string, Address>();
    for (const r of rows) {
      if (!creators.has(r.licenceId)) {
        const l = await this.pub.readContract({ address: this.registry, abi: faceprintRegistryAbi, functionName: "getLicence", args: [BigInt(r.licenceId)] });
        creators.set(r.licenceId, l.creator);
      }
      r.creator = creators.get(r.licenceId);
    }
    return rows.sort((a, b) => Number(b.receiptId) - Number(a.receiptId));
  }

  async lookup(q: Hex) {
    if (!/^0x[0-9a-fA-F]{64}$/.test(q)) return undefined;
    let log: { args: Record<string, any>; transactionHash: Hash; blockNumber: bigint } | undefined;
    const tx = await this.pub.getTransactionReceipt({ hash: q }).catch(() => undefined);
    if (tx) {
      log = parseEventLogs({ abi: faceprintRegistryAbi, eventName: "RenderSettled", logs: tx.logs }).find((l) => eq(l.address, this.registry)) as never;
    } else {
      const receiptId = await this.pub.readContract({ address: this.registry, abi: faceprintRegistryAbi, functionName: "receiptOfRender", args: [q] }).catch(() => 0n);
      if (receiptId > 0n) log = (await this.logs("RenderSettled", { receiptId }))[0];
    }
    if (!log) return undefined;
    const receipt = this.row(log);
    const l = await this.pub.readContract({ address: this.registry, abi: faceprintRegistryAbi, functionName: "getLicence", args: [BigInt(receipt.licenceId)] });
    receipt.creator = l.creator;
    const tagged = (await verifyTagged(this.pub as never, receipt.txHash).catch(() => ({ ours: false }))).ours;
    return { receipt, tagged, explorer: `${NETWORKS[this.chain].explorer}/tx/${receipt.txHash}` };
  }

  async selfStatus(agentAddress: Address) {
    const key = pad(agentAddress, { size: 32 });
    const reg = NETWORKS[this.selfChain].self.registry;
    const [verified, id] = await Promise.all([
      this.selfPub.readContract({ address: reg, abi: selfRegistryAbi, functionName: "isVerifiedAgent", args: [key] }),
      this.selfPub.readContract({ address: reg, abi: selfRegistryAbi, functionName: "getAgentId", args: [key] }),
    ]);
    const owner = id > 0n ? await this.selfPub.readContract({ address: reg, abi: selfRegistryAbi, functionName: "ownerOf", args: [id] }).catch(() => undefined) : undefined;
    return { verified, ...(id > 0n ? { selfAgentId: id.toString() } : {}), ...(owner ? { owner } : {}) };
  }

  async erc8004(agentId: bigint) {
    const identity = NETWORKS[this.chain].erc8004.identity;
    const owner = await this.pub.readContract({ address: identity, abi: identityRegistryAbi, functionName: "ownerOf", args: [agentId] }).catch(() => undefined);
    const w = await this.pub.readContract({ address: identity, abi: identityRegistryAbi, functionName: "getAgentWallet", args: [agentId] }).catch(() => undefined);
    return { owner, wallet: w && !/^0x0{40}$/.test(w) ? w : undefined };
  }

  async selfSiblings(agentId: bigint) {
    const reg = NETWORKS[this.selfChain].self.registry;
    const n = await this.selfPub.readContract({ address: reg, abi: selfRegistryAbi, functionName: "getHumanNullifier", args: [agentId] });
    const ids = n > 0n ? await this.selfPub.readContract({ address: reg, abi: selfRegistryAbi, functionName: "getAgentsForNullifier", args: [n] }) : [agentId];
    return Promise.all(ids.slice(0, 20).map(async (id) => ({
      agentId: id.toString(),
      owner: await this.selfPub.readContract({ address: reg, abi: selfRegistryAbi, functionName: "ownerOf", args: [id] }).catch(() => undefined),
    })));
  }

  async balances(address: Address) {
    const token = NETWORKS[this.chain].token.address;
    const [celo, tok] = await Promise.all([
      this.pub.getBalance({ address }),
      this.pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [address] }),
    ]);
    return { celo: celo.toString(), token: tok.toString() };
  }

  async txTime(hash: Hex) {
    const r = await this.pub.getTransactionReceipt({ hash }).catch(() => undefined);
    if (!r) return undefined;
    const b = await this.pub.getBlock({ blockNumber: r.blockNumber });
    return { ok: r.status === "success", at: new Date(Number(b.timestamp) * 1000).toISOString() };
  }

  async sessionSpendToday(wallet: Address, sessionPublicKey: Hex, token: Address) {
    try {
      const infos = await this.pub.readContract({ address: wallet, abi: spendInfosAbi, functionName: "spendInfos", args: [keyHashForSessionOrKey(sessionPublicKey)] });
      const i = infos.find((x) => eq(x.token, token));
      return i ? { limit: i.limit.toString(), spent: i.currentSpent.toString() } : undefined;
    } catch { return undefined; }
  }
}
