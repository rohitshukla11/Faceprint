/**
 * Canonical ERC-8004 IdentityRegistry: register(agentURI) mints an agent NFT
 * to msg.sender; the agent URI is the registration record. Faceprint
 * publishes records as data: URIs (self-contained, no hosting).
 */
import { decodeEventLog, parseAbi, type Address, type Log } from "viem";

export const identityRegistryAbi = parseAbi([
  "function register(string agentURI) returns (uint256 agentId)",
  "function setAgentURI(uint256 agentId, string newURI)",
  "function tokenURI(uint256 tokenId) view returns (string)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "event Registered(uint256 indexed agentId, string agentURI, address indexed owner)",
]);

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
  return PREFIX + Buffer.from(JSON.stringify(record), "utf8").toString("base64");
}

export function fromDataUri(uri: string): RegistrationRecord {
  if (!uri.startsWith(PREFIX)) throw new Error("not a base64 JSON data URI");
  return JSON.parse(Buffer.from(uri.slice(PREFIX.length), "base64").toString("utf8")) as RegistrationRecord;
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
