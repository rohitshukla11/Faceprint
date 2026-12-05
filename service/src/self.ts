/**
 * Step 1: is there a verified adult human behind this agent?
 *
 * SelfAgentVerifier checks the request signature and the agent's on-chain
 * Self Agent ID. On top of it, our own checks close known gaps
 * (docs/RESEARCH.md, "Self on mainnet"):
 *   - credentials must be readable (the SDK skips age/OFAC checks when they are not);
 *   - age >= 18 from the credentials themselves;
 *   - OFAC by name: ofac[1] (name + DOB) and ofac[2] (name + YOB) must both pass.
 *     We do not use requireOFAC(): it reads only ofac[0] (passport number) and
 *     so rejects every Aadhaar, EU ID and KYC holder.
 *   - a per-human nullifier must be present (it keys the quota).
 */
import { SelfAgentVerifier, type VerificationResult } from "@selfxyz/agent-sdk";
import { NETWORKS, type ChainName } from "@faceprint/chain";
import { parseAbi, type Address, type PublicClient } from "viem";

export interface VerifiedAgent {
  /** Self Agent ID (Self registry NFT) */
  selfAgentId: bigint;
  /** address of the agent's signing key */
  agentAddress: Address;
  /** per-human ID shared by all of that human's agents */
  nullifier: bigint;
  /** the human's wallet: owner of the Self Agent ID NFT (linked mode) */
  human: Address;
}

export type AgentCheck = { ok: true; agent: VerifiedAgent } | { ok: false; reason: string };

export interface SignedRequest {
  method: string;
  /** path + query, as the agent signed it */
  url: string;
  body: string;
  headers: Record<string, string | undefined>;
}

export interface AgentVerifier {
  verify(req: SignedRequest): Promise<AgentCheck>;
}

/** Our checks on a verifier result, separate from the SDK so they can be tested alone. */
export function checkResult(r: Pick<VerificationResult, "valid" | "error" | "agentId" | "agentAddress" | "nullifier" | "credentials">): { ok: true } | { ok: false; reason: string } {
  if (!r.valid) return { ok: false, reason: r.error ?? "invalid" };
  if (!r.agentId || r.agentId === 0n) return { ok: false, reason: "not_registered" };
  if (!r.credentials) return { ok: false, reason: "credentials_unreadable" };
  if (BigInt(r.credentials.olderThan ?? 0) < 18n) return { ok: false, reason: "under_18" };
  const ofac = r.credentials.ofac ?? [];
  if (!(ofac[1] === true && ofac[2] === true)) return { ok: false, reason: "ofac_name_check_failed" };
  if (!r.nullifier || r.nullifier === 0n) return { ok: false, reason: "no_human_nullifier" };
  return { ok: true };
}

const selfRegistryAbi = parseAbi(["function ownerOf(uint256 tokenId) view returns (address)"]);

export class SelfVerifier implements AgentVerifier {
  private readonly verifier: SelfAgentVerifier;
  constructor(private readonly chain: ChainName, private readonly client: PublicClient) {
    this.verifier = SelfAgentVerifier.create()
      .network(chain === "celo" ? "mainnet" : "testnet")
      .requireAge(18)
      .includeCredentials()
      .sybilLimit(10) // >0 so the SDK fetches the nullifier; 10 = registry max per human
      .build();
  }

  async verify(req: SignedRequest): Promise<AgentCheck> {
    const signature = req.headers["x-self-agent-signature"];
    const timestamp = req.headers["x-self-agent-timestamp"];
    if (!signature || !timestamp) return { ok: false, reason: "no_self_signature" };
    let r: VerificationResult;
    try {
      r = await this.verifier.verify({
        signature, timestamp, method: req.method, url: req.url, body: req.body,
        keytype: req.headers["x-self-agent-keytype"], agentKey: req.headers["x-self-agent-key"],
      });
    } catch (e) {
      return { ok: false, reason: `verifier_error: ${(e as Error).message.slice(0, 120)}` };
    }
    const c = checkResult(r);
    if (!c.ok) return c;
    const human = await this.client.readContract({
      address: NETWORKS[this.chain].self.registry, abi: selfRegistryAbi, functionName: "ownerOf", args: [r.agentId],
    });
    return { ok: true, agent: { selfAgentId: r.agentId, agentAddress: r.agentAddress as Address, nullifier: r.nullifier, human } };
  }
}
