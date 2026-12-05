import { parseAbi } from "viem";

/** Hand-written subset of the FaceprintRegistry ABI used off-chain. */
export const faceprintRegistryAbi = parseAbi([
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
  "function isService(address) view returns (bool)",
  "function isTokenAllowed(address) view returns (bool)",
  "function owner() view returns (address)",
  "event LicenceRegistered(uint256 indexed licenceId, address indexed creator, address indexed token, uint128 pricePerRender, uint32 renderCap, uint8 formats, bytes32 doNotListHash, string doNotListURI, uint64 expiry)",
  "event LicenceRevoked(uint256 indexed licenceId, address indexed creator)",
  "event JobPaid(bytes32 indexed jobId, uint256 indexed licenceId, address indexed payer, uint256 amount, uint8 format)",
  "event JobRefunded(bytes32 indexed jobId, address indexed payer, address indexed caller, uint256 amount)",
  "event RenderSettled(uint256 indexed receiptId, uint256 indexed licenceId, address indexed payer, bytes32 jobId, uint256 amount, uint8 format, bytes32 renderHash, bytes32 promptHash)",
]);

export const FORMAT = { "9:16": 1, "1:1": 2, "16:9": 4 } as const;
export type Format = keyof typeof FORMAT;

export const RENDER_STATUS = ["Renderable", "NotFound", "Revoked", "Expired", "CapReached", "FormatNotAllowed"] as const;

export const REFUND_DELAY_SECONDS = 30 * 60;
