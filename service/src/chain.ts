/**
 * Everything the service reads from or writes to Celo, behind one interface so
 * the HTTP flow can be tested without a chain. Writes go through the tagged
 * sender (ERC-8021 suffix with our attribution code).
 */
import {
  JOB_STATE, NETWORKS, faceprintRegistryAbi, identityRegistryAbi, writeTagged, type ChainName,
} from "@faceprint/chain";
import { erc20Abi, parseEventLogs, type Address, type Hash, type Hex, type PublicClient, type WalletClient } from "viem";

export interface LicenceView {
  creator: Address;
  expiry: bigint;
  formats: number;
  revoked: boolean;
  token: Address;
  renderCap: number;
  renderCount: number;
  reserved: number;
  pricePerRender: bigint;
  doNotListHash: Hex;
  doNotListURI: string;
}

export interface JobPaidEvent {
  jobId: Hex;
  licenceId: bigint;
  payer: Address;
  amount: bigint;
  format: number;
  blockTimestamp: bigint;
}

export interface ServiceChain {
  readonly serviceAddress: Address;
  renderStatus(licenceId: bigint, format: number): Promise<number>;
  getLicence(licenceId: bigint): Promise<LicenceView>;
  erc8004Owner(agentId: bigint): Promise<Address | undefined>;
  erc8004AgentWallet(agentId: bigint): Promise<Address | undefined>;
  /** the JobPaid event for `jobId` in tx `txHash` on our registry, if the tx succeeded */
  findJobPaid(txHash: Hash, jobId: Hex): Promise<JobPaidEvent | undefined>;
  jobState(jobId: Hex): Promise<(typeof JOB_STATE)[number]>;
  settle(jobId: Hex, renderHash: Hex, promptHash: Hex): Promise<Hash>;
  /** `afterTx`: the facilitator's payment to the service; settleDirect waits until its funds are visible */
  settleDirect(licenceId: bigint, payer: Address, amount: bigint, renderHash: Hex, promptHash: Hex, format: number, afterTx?: Hash): Promise<Hash>;
  /** return an unsettled escrow job to its payer (allowed REFUND_DELAY after pay, or at once if consent ended) */
  refund(jobId: Hex): Promise<Hash>;
}

export class ViemServiceChain implements ServiceChain {
  readonly serviceAddress: Address;
  constructor(
    private readonly chain: ChainName,
    private readonly pub: PublicClient,
    private readonly wallet: WalletClient,
    private readonly registry: Address,
  ) {
    this.serviceAddress = wallet.account!.address;
  }
  private get identity() { return NETWORKS[this.chain].erc8004.identity; }

  async renderStatus(licenceId: bigint, format: number) {
    return Number(await this.pub.readContract({ address: this.registry, abi: faceprintRegistryAbi, functionName: "renderStatus", args: [licenceId, format] }));
  }
  async getLicence(licenceId: bigint): Promise<LicenceView> {
    // a licence registered a moment ago may not be on this RPC node yet: retry a revert a few times
    let l;
    for (let i = 0; ; i++) {
      try { l = await this.pub.readContract({ address: this.registry, abi: faceprintRegistryAbi, functionName: "getLicence", args: [licenceId] }); break; }
      catch (e) { if (i >= 3) throw e; await new Promise((r) => setTimeout(r, 1500)); }
    }
    return { ...l, formats: Number(l.formats), renderCap: Number(l.renderCap), renderCount: Number(l.renderCount), reserved: Number(l.reserved) };
  }
  async erc8004Owner(agentId: bigint) {
    try { return await this.pub.readContract({ address: this.identity, abi: identityRegistryAbi, functionName: "ownerOf", args: [agentId] }); }
    catch { return undefined; }
  }
  async erc8004AgentWallet(agentId: bigint) {
    try {
      const w = await this.pub.readContract({ address: this.identity, abi: identityRegistryAbi, functionName: "getAgentWallet", args: [agentId] });
      return w === "0x0000000000000000000000000000000000000000" ? undefined : w;
    } catch { return undefined; }
  }
  async findJobPaid(txHash: Hash, jobId: Hex) {
    const receipt = await this.pub.getTransactionReceipt({ hash: txHash }).catch(() => undefined);
    if (!receipt || receipt.status !== "success") return undefined;
    const ev = parseEventLogs({ abi: faceprintRegistryAbi, eventName: "JobPaid", logs: receipt.logs })
      .find((l) => l.address.toLowerCase() === this.registry.toLowerCase() && l.args.jobId.toLowerCase() === jobId.toLowerCase());
    if (!ev) return undefined;
    const block = await this.pub.getBlock({ blockNumber: receipt.blockNumber });
    return { jobId: ev.args.jobId, licenceId: ev.args.licenceId, payer: ev.args.payer, amount: ev.args.amount, format: Number(ev.args.format), blockTimestamp: block.timestamp };
  }
  async jobState(jobId: Hex) {
    const j = await this.pub.readContract({ address: this.registry, abi: faceprintRegistryAbi, functionName: "getJob", args: [jobId] });
    return JOB_STATE[Number(j.state)] ?? "None";
  }
  private async confirm(hash: Hash) {
    const r = await this.pub.waitForTransactionReceipt({ hash });
    if (r.status !== "success") throw new Error(`tx reverted: ${hash}`);
    return hash;
  }
  async settle(jobId: Hex, renderHash: Hex, promptHash: Hex) {
    return this.confirm(await writeTagged(this.wallet as never, { address: this.registry, abi: faceprintRegistryAbi, functionName: "settle", args: [jobId, renderHash, promptHash] }));
  }
  async settleDirect(licenceId: bigint, payer: Address, amount: bigint, renderHash: Hex, promptHash: Hex, format: number, afterTx?: Hash) {
    // The facilitator answers once it has sent its tx; settleDirect pulls those funds from the service, so it must
    // not run before they land. A load-balanced RPC can return the receipt before every node has the block, so
    // also wait (briefly) until the balance shows them.
    if (afterTx) {
      const r = await this.pub.waitForTransactionReceipt({ hash: afterTx, timeout: 90_000 });
      if (r.status !== "success") throw new Error(`payment tx reverted: ${afterTx}`);
      const token = NETWORKS[this.chain].token.address;
      for (let i = 0; i < 15; i++) {
        const b = await this.pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [this.serviceAddress] });
        if (b >= amount) break;
        await new Promise((res) => setTimeout(res, 1000));
      }
    }
    return this.confirm(await writeTagged(this.wallet as never, {
      address: this.registry, abi: faceprintRegistryAbi, functionName: "settleDirect", args: [licenceId, payer, amount, renderHash, promptHash, format],
    }));
  }
  async refund(jobId: Hex) {
    return this.confirm(await writeTagged(this.wallet as never, { address: this.registry, abi: faceprintRegistryAbi, functionName: "refund", args: [jobId] }));
  }
  /** One-time: let the registry pull the service's token for settleDirect. */
  async ensureAllowance(token: Address, min: bigint) {
    const a = await this.pub.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [this.serviceAddress, this.registry] });
    if (a >= min) return undefined;
    return this.confirm(await writeTagged(this.wallet as never, { address: token, abi: erc20Abi, functionName: "approve", args: [this.registry, 2n ** 256n - 1n] }));
  }
}
