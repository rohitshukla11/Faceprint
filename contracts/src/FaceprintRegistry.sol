// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title FaceprintRegistry
/// @notice Creators license their face for AI ads on their own terms. Consent
/// lives here: a licence is renderable only while active, unrevoked, unexpired
/// and under its cap. Two ways to pay for a render:
///  - Direct (standard x402): the render service already holds the brand's
///    payment and calls `settleDirect`, which pays the creator.
///  - Escrow (smart-wallet agents): the brand's wallet calls `pay`, which
///    checks consent and holds the money against a job id; the service then
///    calls `settle` with the render hash to release it to the creator, or the
///    job is refunded (immediately if consent ended, else after REFUND_DELAY).
/// Every settled render leaves a receipt keyed by the sha256 of its bytes.
contract FaceprintRegistry is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ---------------------------------------------------------------- formats
    uint8 public constant FORMAT_9_16 = 1 << 0;
    uint8 public constant FORMAT_1_1 = 1 << 1;
    uint8 public constant FORMAT_16_9 = 1 << 2;
    uint8 public constant ALL_FORMATS = FORMAT_9_16 | FORMAT_1_1 | FORMAT_16_9;

    /// @notice An unsettled escrow job can be refunded after this long.
    uint64 public constant REFUND_DELAY = 30 minutes;

    // ------------------------------------------------------------------ types
    struct Licence {
        address creator;
        uint64 expiry; // unix seconds; renderable while block.timestamp < expiry
        uint8 formats; // bitmask of FORMAT_*
        bool revoked;
        address token; // ERC-20 the creator is paid in
        uint32 renderCap;
        uint32 renderCount; // settled renders
        uint32 reserved; // paid escrow jobs not yet settled or refunded
        uint128 pricePerRender; // minimum amount per render, token atomic units
        bytes32 doNotListHash; // keccak256 of the do-not-list document
        string doNotListURI; // where the document lives (ipfs://, https://)
    }

    enum JobState {
        None,
        Paid,
        Settled,
        Refunded
    }

    struct Job {
        address payer;
        uint64 createdAt;
        uint8 format;
        JobState state;
        bool selfPaid; // payer is the licence's creator (one account in both roles)
        uint256 licenceId;
        uint256 amount;
    }

    struct Receipt {
        uint256 licenceId;
        address payer; // who the render was made for (brand agent / smart wallet)
        uint8 format;
        bool selfPaid; // payer == creator: a user paying for a render of their own face
        uint64 timestamp;
        uint256 amount;
        bytes32 renderHash; // sha256 of the final rendered bytes
        bytes32 promptHash; // keccak256 of the canonical prompt record (off-chain JSON)
    }

    /// @notice Why a licence is or is not renderable (see `renderStatus`).
    enum Status {
        Renderable,
        NotFound,
        Revoked,
        Expired,
        CapReached,
        FormatNotAllowed
    }

    // ------------------------------------------------------------------ state
    /// @dev Licence ids start at 1; id 0 never exists.
    uint256 public licenceCount;
    mapping(uint256 => Licence) private _licences;

    mapping(bytes32 => Job) private _jobs;

    /// @dev Receipt ids start at 1.
    uint256 public receiptCount;
    mapping(uint256 => Receipt) private _receipts;
    /// @notice renderHash => receipt id (0 if never settled). A render is paid once.
    mapping(bytes32 => uint256) public receiptOfRender;

    mapping(address => bool) public isService;
    mapping(address => bool) public isTokenAllowed;

    // ----------------------------------------------------------------- events
    event LicenceRegistered(
        uint256 indexed licenceId,
        address indexed creator,
        address indexed token,
        uint128 pricePerRender,
        uint32 renderCap,
        uint8 formats,
        bytes32 doNotListHash,
        string doNotListURI,
        uint64 expiry
    );
    event LicenceRevoked(uint256 indexed licenceId, address indexed creator);
    /// @dev selfPaid: the payer is the licence's creator. Allowed (one account type can hold
    /// both roles); flagged so dashboards can label self-paid renders.
    event JobPaid(
        bytes32 indexed jobId, uint256 indexed licenceId, address indexed payer, uint256 amount, uint8 format, bool selfPaid
    );
    event JobRefunded(bytes32 indexed jobId, address indexed payer, address indexed caller, uint256 amount);
    /// @dev jobId is zero for the direct path.
    event RenderSettled(
        uint256 indexed receiptId,
        uint256 indexed licenceId,
        address indexed payer,
        bytes32 jobId,
        uint256 amount,
        uint8 format,
        bytes32 renderHash,
        bytes32 promptHash,
        bool selfPaid
    );
    event ServiceSet(address indexed service, bool allowed);
    event TokenAllowedSet(address indexed token, bool allowed);

    // ----------------------------------------------------------------- errors
    error ZeroAddress();
    error TokenNotAllowed(address token);
    error InvalidPrice();
    error InvalidRenderCap();
    error InvalidFormats(uint8 formats);
    error InvalidExpiry(uint64 expiry);
    error LicenceNotFound(uint256 licenceId);
    error NotCreator(uint256 licenceId, address caller);
    error NotService(address caller);
    error AlreadyRevoked(uint256 licenceId);
    error LicenceIsRevoked(uint256 licenceId);
    error LicenceExpired(uint256 licenceId, uint64 expiry);
    error RenderCapReached(uint256 licenceId, uint32 renderCap);
    error FormatNotAllowed(uint256 licenceId, uint8 format);
    error Underpaid(uint256 amount, uint128 pricePerRender);
    error InvalidRenderHash();
    error RenderAlreadySettled(bytes32 renderHash, uint256 receiptId);
    error InvalidJobId();
    error JobExists(bytes32 jobId);
    error JobNotPaid(bytes32 jobId, JobState state);
    error NotPayerOrService(bytes32 jobId, address caller);
    error RefundTooEarly(bytes32 jobId, uint64 availableAt);

    constructor(address initialOwner) Ownable(initialOwner) {}

    modifier onlyService() {
        if (!isService[msg.sender]) revert NotService(msg.sender);
        _;
    }

    // ------------------------------------------------------------------ admin
    function setService(address service, bool allowed) external onlyOwner {
        if (service == address(0)) revert ZeroAddress();
        isService[service] = allowed;
        emit ServiceSet(service, allowed);
    }

    /// @notice Only allow-listed stablecoins: no fee-on-transfer or hook tokens.
    function setTokenAllowed(address token, bool allowed) external onlyOwner {
        if (token == address(0)) revert ZeroAddress();
        isTokenAllowed[token] = allowed;
        emit TokenAllowedSet(token, allowed);
    }

    // ---------------------------------------------------------------- creator
    /// @notice Register a licence on your own face. msg.sender is the creator.
    function registerLicence(
        address token,
        uint128 pricePerRender,
        uint32 renderCap,
        uint8 formats,
        bytes32 doNotListHash,
        string calldata doNotListURI,
        uint64 expiry
    ) external returns (uint256 licenceId) {
        if (!isTokenAllowed[token]) revert TokenNotAllowed(token);
        if (pricePerRender == 0) revert InvalidPrice();
        if (renderCap == 0) revert InvalidRenderCap();
        if (formats == 0 || formats & ~ALL_FORMATS != 0) revert InvalidFormats(formats);
        if (expiry <= block.timestamp) revert InvalidExpiry(expiry);

        licenceId = ++licenceCount;
        Licence storage l = _licences[licenceId];
        l.creator = msg.sender;
        l.expiry = expiry;
        l.formats = formats;
        l.token = token;
        l.renderCap = renderCap;
        l.pricePerRender = pricePerRender;
        l.doNotListHash = doNotListHash;
        l.doNotListURI = doNotListURI;

        emit LicenceRegistered(
            licenceId, msg.sender, token, pricePerRender, renderCap, formats, doNotListHash, doNotListURI, expiry
        );
    }

    /// @notice Withdraw consent. Instant and final: no later render can settle,
    /// and every unsettled escrow job becomes refundable at once.
    function revoke(uint256 licenceId) external {
        Licence storage l = _existing(licenceId);
        if (msg.sender != l.creator) revert NotCreator(licenceId, msg.sender);
        if (l.revoked) revert AlreadyRevoked(licenceId);
        l.revoked = true;
        emit LicenceRevoked(licenceId, msg.sender);
    }

    // ------------------------------------------------------------ escrow path
    /// @notice Pay for one render into escrow. msg.sender (the brand's wallet)
    /// is the payer and must have approved `amount` of the licence token.
    /// Reserves one render of the licence cap until settled or refunded.
    function pay(uint256 licenceId, bytes32 jobId, uint256 amount, uint8 format) external nonReentrant {
        if (jobId == bytes32(0)) revert InvalidJobId();
        if (_jobs[jobId].state != JobState.None) revert JobExists(jobId);
        Licence storage l = _existing(licenceId);
        _requireRenderable(l, licenceId, format);
        if (amount < l.pricePerRender) revert Underpaid(amount, l.pricePerRender);

        l.reserved += 1;
        bool selfPaid = msg.sender == l.creator;
        _jobs[jobId] = Job({
            payer: msg.sender,
            // forge-lint: disable-next-line(unsafe-typecast)
            createdAt: uint64(block.timestamp),
            format: format,
            state: JobState.Paid,
            selfPaid: selfPaid,
            licenceId: licenceId,
            amount: amount
        });
        emit JobPaid(jobId, licenceId, msg.sender, amount, format, selfPaid);

        IERC20(l.token).safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Release an escrowed payment to the creator for a finished render.
    /// Reverts if consent ended (revoked or expired) since `pay`: refund instead.
    function settle(bytes32 jobId, bytes32 renderHash, bytes32 promptHash)
        external
        onlyService
        nonReentrant
        returns (uint256 receiptId)
    {
        Job storage j = _jobs[jobId];
        if (j.state != JobState.Paid) revert JobNotPaid(jobId, j.state);
        _requireNewRender(renderHash);
        uint256 licenceId = j.licenceId;
        Licence storage l = _licences[licenceId];
        if (l.revoked) revert LicenceIsRevoked(licenceId);
        if (block.timestamp >= l.expiry) revert LicenceExpired(licenceId, l.expiry);

        j.state = JobState.Settled;
        l.reserved -= 1;
        l.renderCount += 1; // the cap slot was reserved at pay time
        receiptId = _writeReceipt(licenceId, j.payer, jobId, j.amount, j.format, renderHash, promptHash, j.selfPaid);

        IERC20(l.token).safeTransfer(l.creator, j.amount);
    }

    /// @notice Return an unsettled escrow payment to the payer. Callable by the
    /// payer or a service: at once if the licence was revoked or has expired,
    /// otherwise REFUND_DELAY after `pay`.
    function refund(bytes32 jobId) external nonReentrant {
        Job storage j = _jobs[jobId];
        if (j.state != JobState.Paid) revert JobNotPaid(jobId, j.state);
        if (msg.sender != j.payer && !isService[msg.sender]) revert NotPayerOrService(jobId, msg.sender);
        Licence storage l = _licences[j.licenceId];
        bool consentEnded = l.revoked || block.timestamp >= l.expiry;
        uint64 availableAt = j.createdAt + REFUND_DELAY;
        if (!consentEnded && block.timestamp < availableAt) revert RefundTooEarly(jobId, availableAt);

        j.state = JobState.Refunded;
        l.reserved -= 1;
        emit JobRefunded(jobId, j.payer, msg.sender, j.amount);

        IERC20(l.token).safeTransfer(j.payer, j.amount);
    }

    // ------------------------------------------------------------ direct path
    /// @notice Standard x402 path: the service already received the brand's
    /// payment and forwards `amount` (pulled from the service) to the creator.
    function settleDirect(
        uint256 licenceId,
        address payer,
        uint256 amount,
        bytes32 renderHash,
        bytes32 promptHash,
        uint8 format
    ) external onlyService nonReentrant returns (uint256 receiptId) {
        if (payer == address(0)) revert ZeroAddress();
        _requireNewRender(renderHash);
        Licence storage l = _existing(licenceId);
        _requireRenderable(l, licenceId, format);
        if (amount < l.pricePerRender) revert Underpaid(amount, l.pricePerRender);

        l.renderCount += 1;
        receiptId = _writeReceipt(licenceId, payer, bytes32(0), amount, format, renderHash, promptHash, payer == l.creator);

        IERC20(l.token).safeTransferFrom(msg.sender, l.creator, amount);
    }

    // ------------------------------------------------------------------ views
    /// @notice Pre-check for the render service, before any billed generation.
    function isRenderable(uint256 licenceId, uint8 format) external view returns (bool) {
        return renderStatus(licenceId, format) == Status.Renderable;
    }

    /// @notice Same check as `isRenderable`, with the reason when it fails.
    /// Paid-but-unsettled escrow jobs count against the cap.
    function renderStatus(uint256 licenceId, uint8 format) public view returns (Status) {
        Licence storage l = _licences[licenceId];
        if (l.creator == address(0)) return Status.NotFound;
        if (l.revoked) return Status.Revoked;
        if (block.timestamp >= l.expiry) return Status.Expired;
        if (uint256(l.renderCount) + l.reserved >= l.renderCap) return Status.CapReached;
        if (!_formatAllowed(l.formats, format)) return Status.FormatNotAllowed;
        return Status.Renderable;
    }

    function getLicence(uint256 licenceId) external view returns (Licence memory) {
        return _existing(licenceId);
    }

    function getJob(bytes32 jobId) external view returns (Job memory) {
        return _jobs[jobId];
    }

    function getReceipt(uint256 receiptId) external view returns (Receipt memory) {
        return _receipts[receiptId];
    }

    /// @notice Receipt for a rendered file, by the sha256 of its bytes (Verify page).
    function receiptByRender(bytes32 renderHash) external view returns (uint256 receiptId, Receipt memory receipt) {
        receiptId = receiptOfRender[renderHash];
        receipt = _receipts[receiptId];
    }

    // --------------------------------------------------------------- internal
    function _existing(uint256 licenceId) private view returns (Licence storage l) {
        l = _licences[licenceId];
        if (l.creator == address(0)) revert LicenceNotFound(licenceId);
    }

    function _requireRenderable(Licence storage l, uint256 licenceId, uint8 format) private view {
        if (l.revoked) revert LicenceIsRevoked(licenceId);
        if (block.timestamp >= l.expiry) revert LicenceExpired(licenceId, l.expiry);
        if (uint256(l.renderCount) + l.reserved >= l.renderCap) revert RenderCapReached(licenceId, l.renderCap);
        if (!_formatAllowed(l.formats, format)) revert FormatNotAllowed(licenceId, format);
    }

    function _requireNewRender(bytes32 renderHash) private view {
        if (renderHash == bytes32(0)) revert InvalidRenderHash();
        uint256 prior = receiptOfRender[renderHash];
        if (prior != 0) revert RenderAlreadySettled(renderHash, prior);
    }

    function _writeReceipt(
        uint256 licenceId,
        address payer,
        bytes32 jobId,
        uint256 amount,
        uint8 format,
        bytes32 renderHash,
        bytes32 promptHash,
        bool selfPaid
    ) private returns (uint256 receiptId) {
        receiptId = ++receiptCount;
        _receipts[receiptId] = Receipt({
            licenceId: licenceId,
            payer: payer,
            format: format,
            selfPaid: selfPaid,
            // forge-lint: disable-next-line(unsafe-typecast)
            timestamp: uint64(block.timestamp), // safe until year 584,942,417,355
            amount: amount,
            renderHash: renderHash,
            promptHash: promptHash
        });
        receiptOfRender[renderHash] = receiptId;
        emit RenderSettled(receiptId, licenceId, payer, jobId, amount, format, renderHash, promptHash, selfPaid);
    }

    /// @dev `format` must be exactly one known bit, and that bit must be licensed.
    function _formatAllowed(uint8 allowed, uint8 format) private pure returns (bool) {
        return format != 0 && format & (format - 1) == 0 && format & ALL_FORMATS != 0 && allowed & format != 0;
    }
}
