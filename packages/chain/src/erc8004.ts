/**
 * Canonical ERC-8004 IdentityRegistry: register(agentURI) mints an agent NFT
 * to msg.sender; the agent URI is the registration record. Faceprint
 * publishes records as data: URIs (self-contained, no hosting).
 */
import { decodeEventLog, parseAbi, type Address, type Log } from "viem";
import { base64ToUtf8, utf8ToBase64 } from "./b64.js";

export const identityRegistryAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function transferFrom(address from, address to, uint256 tokenId)",
  "function getAgentWallet(uint256 agentId) view returns (address)",
  "function setAgentWallet(uint256 agentId, address newWallet, uint256 deadline, bytes signature)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

/**
 * EIP-712 for setAgentWallet: the new wallet signs it, the agent's owner sends it.
 * A transfer of the agent NFT clears agentWallet, so set it again after one.
 */
export const agentWalletTypes = {
  AgentWalletSet: [
    { name: "agentId", type: "uint256" },
    { name: "newWallet", type: "address" },
    { name: "owner", type: "address" },
    { name: "deadline", type: "uint256" },
  ],
} as const;
export const agentWalletDomain = (chainId: number, registry: Address) =>
  ({ name: "ERC8004IdentityRegistry", version: "1", chainId, verifyingContract: registry }) as const;

export const REGISTRATION_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

export interface AgentService {
  name: string;
  endpoint: string;
  version?: string;
}

export interface AgentRegistration {
  agentId: number;
  /** CAIP-10 style: eip155:<chainId>:<registry> */
  agentRegistry: string;
}

export interface RegistrationRecord {
  type: typeof REGISTRATION_TYPE;
  name: string;
  description: string;
  image?: string;
  services: AgentService[];
  x402Support: boolean;
  active: boolean;
  registrations: AgentRegistration[];
  supportedTrust?: string[];
}

export const caip10 = (chainId: number, address: Address) => `eip155:${chainId}:${address}`;

export function registrationRecord(r: Omit<RegistrationRecord, "type" | "registrations"> & {
  registrations?: AgentRegistration[];
}): RegistrationRecord {
  return { type: REGISTRATION_TYPE, ...r, registrations: r.registrations ?? [] };
}

const PREFIX = "data:application/json;base64,";

export function toDataUri(record: RegistrationRecord): string {
  return PREFIX + utf8ToBase64(JSON.stringify(record));
}

export function fromDataUri(uri: string): RegistrationRecord {
  if (!uri.startsWith(PREFIX)) throw new Error("not a base64 JSON data URI");
  return JSON.parse(base64ToUtf8(uri.slice(PREFIX.length))) as RegistrationRecord;
}

/** The agentId minted to `owner` by `registry`, from a receipt's logs. */
export function registeredAgentId(logs: readonly Log[], registry: Address, owner: Address): bigint {
  for (const log of logs) {
    if (log.address.toLowerCase() !== registry.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: identityRegistryAbi, data: log.data, topics: log.topics });
      if (ev.eventName === "Registered" && ev.args.owner.toLowerCase() === owner.toLowerCase()) return ev.args.agentId;
    } catch {
      // not a Registered event
    }
  }
  throw new Error(`no Registered event for ${owner} from ${registry}`);
}
