import { parseAbi } from "viem";

/** Hand-written subset of the FaceprintRegistry ABI used off-chain. */
export const faceprintRegistryAbi = parseAbi([
  "struct Licence { address creator; uint64 expiry; uint8 formats; bool revoked; address token; uint32 renderCap; uint32 renderCount; uint32 reserved; uint128 pricePerRender; bytes32 doNotListHash; string doNotListURI; }",
  "struct Job { address payer; uint64 createdAt; uint8 format; uint8 state; bool selfPaid; uint256 licenceId; uint256 amount; }",
  "struct Receipt { uint256 licenceId; address payer; uint8 format; bool selfPaid; uint64 timestamp; uint256 amount; bytes32 renderHash; bytes32 promptHash; }",
  "function registerLicence(address token, uint128 pricePerRender, uint32 renderCap, uint8 formats, bytes32 doNotListHash, string doNotListURI, uint64 expiry) returns (uint256)",
  "function revoke(uint256 licenceId)",
  "function pay(uint256 licenceId, bytes32 jobId, uint256 amount, uint8 format)",
  "function settle(bytes32 jobId, bytes32 renderHash, bytes32 promptHash) returns (uint256)",
  "function refund(bytes32 jobId)",
  "function settleDirect(uint256 licenceId, address payer, uint256 amount, bytes32 renderHash, bytes32 promptHash, uint8 format) returns (uint256)",
  "function setService(address service, bool allowed)",
  "function setTokenAllowed(address token, bool allowed)",
  "function isRenderable(uint256 licenceId, uint8 format) view returns (bool)",
  "function renderStatus(uint256 licenceId, uint8 format) view returns (uint8)",
  "function receiptOfRender(bytes32 renderHash) view returns (uint256)",
  "function licenceCount() view returns (uint256)",
  "function getLicence(uint256 licenceId) view returns (Licence)",
  "function getJob(bytes32 jobId) view returns (Job)",
  "function getReceipt(uint256 receiptId) view returns (Receipt)",
  "function isService(address) view returns (bool)",
  "function isTokenAllowed(address) view returns (bool)",
  "function owner() view returns (address)",
  "event LicenceRegistered(uint256 indexed licenceId, address indexed creator, address indexed token, uint128 pricePerRender, uint32 renderCap, uint8 formats, bytes32 doNotListHash, string doNotListURI, uint64 expiry)",
  "event LicenceRevoked(uint256 indexed licenceId, address indexed creator)",
  "event JobPaid(bytes32 indexed jobId, uint256 indexed licenceId, address indexed payer, uint256 amount, uint8 format, bool selfPaid)",
  "event JobRefunded(bytes32 indexed jobId, address indexed payer, address indexed caller, uint256 amount)",
  "event RenderSettled(uint256 indexed receiptId, uint256 indexed licenceId, address indexed payer, bytes32 jobId, uint256 amount, uint8 format, bytes32 renderHash, bytes32 promptHash, bool selfPaid)",
]);

/**
 * One account type: the same wallet can be a creator (licences on its own face)
 * and a brand (owns an agent and its Altana wallet). The contract allows a
 * payer to be the licence's creator and flags it as `selfPaid` on the job, the
 * receipt and both events, so dashboards can label those renders.
 */
export const isSelfPaid = (r: { selfPaid: boolean }) => r.selfPaid;

export const FORMAT = { "9:16": 1, "1:1": 2, "16:9": 4 } as const;
export type Format = keyof typeof FORMAT;

export const JOB_STATE = ["None", "Paid", "Settled", "Refunded"] as const;

export const RENDER_STATUS = ["Renderable", "NotFound", "Revoked", "Expired", "CapReached", "FormatNotAllowed"] as const;

export const REFUND_DELAY_SECONDS = 30 * 60;
