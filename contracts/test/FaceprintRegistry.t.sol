// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {FaceprintRegistry} from "../src/FaceprintRegistry.sol";

contract TestUSD is ERC20 {
    constructor() ERC20("Test USD", "tUSD") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev Hostile token: on every transfer it tries to call back into the registry.
contract ReentrantToken is TestUSD {
    FaceprintRegistry public target;
    bytes public reentryCall;

    function arm(FaceprintRegistry t, bytes calldata data) external {
        target = t;
        reentryCall = data;
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (address(target) != address(0) && reentryCall.length != 0 && from != address(0)) {
            bytes memory data = reentryCall;
            reentryCall = ""; // one attempt only
            (bool ok, bytes memory ret) = address(target).call(data);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
        }
    }
}

contract FaceprintRegistryTest is Test {
    FaceprintRegistry reg;
    TestUSD usd;

    address owner = makeAddr("owner");
    address service = makeAddr("render-service");
    // Synthetic personas only: no real people.
    address creator = makeAddr("synthetic-creator-maya");
    address otherCreator = makeAddr("synthetic-creator-theo");
    address brandWallet = makeAddr("brand-agent-wallet");
    address stranger = makeAddr("stranger");

    uint128 constant PRICE = 20_000; // 0.02 tUSD (6 decimals), atomic units
    uint32 constant CAP = 3;
    bytes32 constant DNL_HASH = keccak256("no politics; no alcohol; no gambling");
    string constant DNL_URI = "ipfs://synthetic-do-not-list";
    bytes32 constant JOB = keccak256("job-1");
    bytes32 constant PROMPT = keccak256("synthetic-prompt-record");
    uint8 F916;
    uint8 F11;
    uint8 F169;
    uint64 expiry;

    function setUp() public {
        vm.warp(1_780_000_000);
        reg = new FaceprintRegistry(owner);
        usd = new TestUSD();
        F916 = reg.FORMAT_9_16();
        F11 = reg.FORMAT_1_1();
        F169 = reg.FORMAT_16_9();
        expiry = uint64(block.timestamp + 30 days);

        vm.startPrank(owner);
        reg.setService(service, true);
        reg.setTokenAllowed(address(usd), true);
        vm.stopPrank();

        usd.mint(service, 1_000e6);
        usd.mint(brandWallet, 1_000e6);
        vm.prank(service);
        usd.approve(address(reg), type(uint256).max);
        vm.prank(brandWallet);
        usd.approve(address(reg), type(uint256).max);
    }

    // ------------------------------------------------------------ helpers
    function _register(uint8 formats) internal returns (uint256) {
        vm.prank(creator);
        return reg.registerLicence(address(usd), PRICE, CAP, formats, DNL_HASH, DNL_URI, expiry);
    }

    function _register() internal returns (uint256) {
        return _register(F916 | F11);
    }

    function _settleDirect(uint256 id, bytes32 renderHash) internal returns (uint256) {
        vm.prank(service);
        return reg.settleDirect(id, brandWallet, PRICE, renderHash, PROMPT, F11);
    }

    function _pay(uint256 id, bytes32 jobId) internal {
        vm.prank(brandWallet);
        reg.pay(id, jobId, PRICE, F11);
    }

    function _settle(bytes32 jobId, bytes32 renderHash) internal returns (uint256) {
        vm.prank(service);
        return reg.settle(jobId, renderHash, PROMPT);
    }

    // keccak, not sha256: the sha256 precompile is an external call and would consume vm.prank.
    function _h(uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode("synthetic-render", i));
    }

    function _j(uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode("job", i));
    }

    function _state(bytes32 jobId) internal view returns (FaceprintRegistry.JobState) {
        return reg.getJob(jobId).state;
    }

    // ============================================================ register
    function test_register_storesLicenceAndEmits() public {
        vm.expectEmit(true, true, true, true);
        emit FaceprintRegistry.LicenceRegistered(1, creator, address(usd), PRICE, CAP, F916 | F11, DNL_HASH, DNL_URI, expiry);
        uint256 id = _register();

        assertEq(id, 1);
        assertEq(reg.licenceCount(), 1);
        FaceprintRegistry.Licence memory l = reg.getLicence(id);
        assertEq(l.creator, creator);
        assertEq(l.token, address(usd));
        assertEq(l.pricePerRender, PRICE);
        assertEq(l.renderCap, CAP);
        assertEq(l.renderCount, 0);
        assertEq(l.reserved, 0);
        assertEq(l.formats, F916 | F11);
        assertEq(l.doNotListHash, DNL_HASH);
        assertEq(l.doNotListURI, DNL_URI);
        assertEq(l.expiry, expiry);
        assertFalse(l.revoked);
    }

    function test_register_idsIncrement() public {
        assertEq(_register(), 1);
        assertEq(_register(), 2);
    }

    function test_register_revertsOnTokenNotAllowed() public {
        address bad = address(new TestUSD());
        vm.prank(creator);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.TokenNotAllowed.selector, bad));
        reg.registerLicence(bad, PRICE, CAP, F11, DNL_HASH, DNL_URI, expiry);
    }

    function test_register_revertsOnZeroPriceOrCap() public {
        vm.startPrank(creator);
        vm.expectRevert(FaceprintRegistry.InvalidPrice.selector);
        reg.registerLicence(address(usd), 0, CAP, F11, DNL_HASH, DNL_URI, expiry);
        vm.expectRevert(FaceprintRegistry.InvalidRenderCap.selector);
        reg.registerLicence(address(usd), PRICE, 0, F11, DNL_HASH, DNL_URI, expiry);
        vm.stopPrank();
    }

    function test_register_revertsOnBadFormats() public {
        vm.startPrank(creator);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.InvalidFormats.selector, uint8(0)));
        reg.registerLicence(address(usd), PRICE, CAP, 0, DNL_HASH, DNL_URI, expiry);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.InvalidFormats.selector, uint8(8)));
        reg.registerLicence(address(usd), PRICE, CAP, 8, DNL_HASH, DNL_URI, expiry);
        vm.stopPrank();
    }

    function test_register_revertsOnPastOrCurrentExpiry() public {
        uint64 nowTs = uint64(block.timestamp);
        vm.startPrank(creator);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.InvalidExpiry.selector, nowTs));
        reg.registerLicence(address(usd), PRICE, CAP, F11, DNL_HASH, DNL_URI, nowTs);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.InvalidExpiry.selector, nowTs - 1));
        reg.registerLicence(address(usd), PRICE, CAP, F11, DNL_HASH, DNL_URI, nowTs - 1);
        vm.stopPrank();
    }

    // ============================================================== revoke
    function test_revoke_byCreator() public {
        uint256 id = _register();
        vm.expectEmit(true, true, false, false);
        emit FaceprintRegistry.LicenceRevoked(id, creator);
        vm.prank(creator);
        reg.revoke(id);
        assertTrue(reg.getLicence(id).revoked);
        assertFalse(reg.isRenderable(id, F11));
    }

    function test_revoke_revertsForNonCreator() public {
        uint256 id = _register();
        address[2] memory callers = [otherCreator, service];
        for (uint256 i; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.NotCreator.selector, id, callers[i]));
            reg.revoke(id);
        }
    }

    function test_revoke_revertsTwiceOrUnknown() public {
        uint256 id = _register();
        vm.startPrank(creator);
        reg.revoke(id);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.AlreadyRevoked.selector, id));
        reg.revoke(id);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.LicenceNotFound.selector, 42));
        reg.revoke(42);
        vm.stopPrank();
    }

    // ========================================================= escrow: pay
    function test_pay_escrowsAndReserves() public {
        uint256 id = _register();
        uint256 before = usd.balanceOf(brandWallet);

        vm.expectEmit(true, true, true, true);
        emit FaceprintRegistry.JobPaid(JOB, id, brandWallet, PRICE, F11, false);
        _pay(id, JOB);

        assertEq(usd.balanceOf(brandWallet), before - PRICE);
        assertEq(usd.balanceOf(address(reg)), PRICE);
        assertEq(usd.balanceOf(creator), 0, "creator unpaid until settle");
        FaceprintRegistry.Job memory j = reg.getJob(JOB);
        assertEq(j.payer, brandWallet);
        assertEq(j.licenceId, id);
        assertEq(j.amount, PRICE);
        assertEq(j.format, F11);
        assertEq(j.createdAt, block.timestamp);
        assertEq(uint8(j.state), uint8(FaceprintRegistry.JobState.Paid));
        assertFalse(j.selfPaid);
        assertEq(reg.getLicence(id).reserved, 1);
        assertEq(reg.getLicence(id).renderCount, 0);
    }

    function test_pay_revertsWhenRevoked() public {
        uint256 id = _register();
        vm.prank(creator);
        reg.revoke(id);
        vm.prank(brandWallet);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.LicenceIsRevoked.selector, id));
        reg.pay(id, JOB, PRICE, F11);
    }

    function test_pay_revertsWhenExpired() public {
        uint256 id = _register();
        vm.warp(expiry);
        vm.prank(brandWallet);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.LicenceExpired.selector, id, expiry));
        reg.pay(id, JOB, PRICE, F11);
    }

    function test_pay_revertsOnWrongOrMalformedFormat() public {
        uint256 id = _register(F11);
        uint8[4] memory bad = [F169, F916, F916 | F11, uint8(0)];
        for (uint256 i; i < bad.length; i++) {
            vm.prank(brandWallet);
            vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.FormatNotAllowed.selector, id, bad[i]));
            reg.pay(id, JOB, PRICE, bad[i]);
        }
    }

    function test_pay_revertsWhenUnderpaid() public {
        uint256 id = _register();
        vm.prank(brandWallet);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.Underpaid.selector, PRICE - 1, PRICE));
        reg.pay(id, JOB, PRICE - 1, F11);
    }

    function test_pay_revertsOnBadOrDuplicateJobId() public {
        uint256 id = _register();
        vm.prank(brandWallet);
        vm.expectRevert(FaceprintRegistry.InvalidJobId.selector);
        reg.pay(id, bytes32(0), PRICE, F11);

        _pay(id, JOB);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.JobExists.selector, JOB));
        reg.pay(id, JOB, PRICE, F11);
    }

    function test_pay_revertsOnUnknownLicence() public {
        vm.prank(brandWallet);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.LicenceNotFound.selector, 9));
        reg.pay(9, JOB, PRICE, F11);
    }

    function test_pay_revertsWithoutAllowanceAndLeavesNoState() public {
        uint256 id = _register();
        vm.prank(brandWallet);
        usd.approve(address(reg), 0);
        vm.prank(brandWallet);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(reg), 0, PRICE)
        );
        reg.pay(id, JOB, PRICE, F11);
        assertEq(uint8(_state(JOB)), uint8(FaceprintRegistry.JobState.None));
        assertEq(reg.getLicence(id).reserved, 0);
    }

    // ====================================================== escrow: settle
    function test_settle_paysCreatorFromEscrow() public {
        uint256 id = _register();
        _pay(id, JOB);
        bytes32 h = _h(1);

        vm.expectEmit(true, true, true, true);
        emit FaceprintRegistry.RenderSettled(1, id, brandWallet, JOB, PRICE, F11, h, PROMPT, false);
        uint256 rid = _settle(JOB, h);

        assertEq(usd.balanceOf(creator), PRICE);
        assertEq(usd.balanceOf(address(reg)), 0);
        assertEq(uint8(_state(JOB)), uint8(FaceprintRegistry.JobState.Settled));
        FaceprintRegistry.Licence memory l = reg.getLicence(id);
        assertEq(l.reserved, 0);
        assertEq(l.renderCount, 1);

        FaceprintRegistry.Receipt memory r = reg.getReceipt(rid);
        assertEq(r.licenceId, id);
        assertEq(r.payer, brandWallet);
        assertEq(r.amount, PRICE);
        assertEq(r.format, F11);
        assertEq(r.renderHash, h);
        assertEq(r.promptHash, PROMPT);
        assertEq(r.timestamp, block.timestamp);
        assertFalse(r.selfPaid);
        (uint256 byHash,) = reg.receiptByRender(h);
        assertEq(byHash, rid);
    }

    function test_revokeBetweenPayAndSettle_settleRevertsThenRefund() public {
        uint256 id = _register();
        _pay(id, JOB);
        vm.prank(creator);
        reg.revoke(id);

        vm.prank(service);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.LicenceIsRevoked.selector, id));
        reg.settle(JOB, _h(1), PROMPT);

        uint256 before = usd.balanceOf(brandWallet);
        vm.expectEmit(true, true, true, true);
        emit FaceprintRegistry.JobRefunded(JOB, brandWallet, brandWallet, PRICE);
        vm.prank(brandWallet);
        reg.refund(JOB); // immediately: no REFUND_DELAY wait once consent is withdrawn
        assertEq(usd.balanceOf(brandWallet), before + PRICE);
        assertEq(usd.balanceOf(creator), 0);
        assertEq(usd.balanceOf(address(reg)), 0);
        assertEq(uint8(_state(JOB)), uint8(FaceprintRegistry.JobState.Refunded));
        assertEq(reg.getLicence(id).reserved, 0);
    }

    function test_expiryBetweenPayAndSettle_settleRevertsThenRefund() public {
        uint256 id = _register();
        vm.warp(expiry - 60);
        _pay(id, JOB);
        vm.warp(expiry);

        vm.prank(service);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.LicenceExpired.selector, id, expiry));
        reg.settle(JOB, _h(1), PROMPT);

        vm.prank(service);
        reg.refund(JOB); // immediately: consent ended, well before REFUND_DELAY
        assertEq(usd.balanceOf(address(reg)), 0);
    }

    function test_settle_revertsForNonService() public {
        uint256 id = _register();
        _pay(id, JOB);
        address[3] memory callers = [stranger, creator, brandWallet];
        for (uint256 i; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.NotService.selector, callers[i]));
            reg.settle(JOB, _h(1), PROMPT);
        }
    }

    function test_settle_revertsTwice() public {
        uint256 id = _register();
        _pay(id, JOB);
        _settle(JOB, _h(1));
        vm.prank(service);
        vm.expectRevert(
            abi.encodeWithSelector(FaceprintRegistry.JobNotPaid.selector, JOB, FaceprintRegistry.JobState.Settled)
        );
        reg.settle(JOB, _h(2), PROMPT);
        assertEq(usd.balanceOf(creator), PRICE, "paid once");
    }

    function test_settle_revertsOnUnknownJob() public {
        vm.prank(service);
        vm.expectRevert(
            abi.encodeWithSelector(FaceprintRegistry.JobNotPaid.selector, JOB, FaceprintRegistry.JobState.None)
        );
        reg.settle(JOB, _h(1), PROMPT);
    }

    function test_settle_revertsAfterRefund() public {
        uint256 id = _register();
        _pay(id, JOB);
        vm.warp(block.timestamp + reg.REFUND_DELAY());
        vm.prank(brandWallet);
        reg.refund(JOB);
        vm.prank(service);
        vm.expectRevert(
            abi.encodeWithSelector(FaceprintRegistry.JobNotPaid.selector, JOB, FaceprintRegistry.JobState.Refunded)
        );
        reg.settle(JOB, _h(1), PROMPT);
    }

    function test_settle_revertsOnZeroOrDuplicateRenderHash() public {
        uint256 id = _register();
        _pay(id, _j(1));
        _pay(id, _j(2));
        vm.prank(service);
        vm.expectRevert(FaceprintRegistry.InvalidRenderHash.selector);
        reg.settle(_j(1), bytes32(0), PROMPT);

        uint256 rid = _settle(_j(1), _h(1));
        vm.prank(service);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.RenderAlreadySettled.selector, _h(1), rid));
        reg.settle(_j(2), _h(1), PROMPT);
    }

    // ====================================================== escrow: refund
    function test_refund_tooEarlyWhileLicenceValid() public {
        uint256 id = _register();
        _pay(id, JOB);
        uint64 availableAt = uint64(block.timestamp) + reg.REFUND_DELAY();
        vm.warp(availableAt - 1);
        vm.prank(brandWallet);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.RefundTooEarly.selector, JOB, availableAt));
        reg.refund(JOB);
    }

    function test_refund_afterTimeoutByPayerOrService() public {
        uint256 id = _register();
        _pay(id, _j(1));
        _pay(id, _j(2));
        vm.warp(block.timestamp + reg.REFUND_DELAY());

        uint256 before = usd.balanceOf(brandWallet);
        vm.prank(brandWallet);
        reg.refund(_j(1));
        vm.expectEmit(true, true, true, true);
        emit FaceprintRegistry.JobRefunded(_j(2), brandWallet, service, PRICE);
        vm.prank(service);
        reg.refund(_j(2)); // service-initiated refund still pays the payer
        assertEq(usd.balanceOf(brandWallet), before + 2 * PRICE);
        assertEq(reg.getLicence(id).reserved, 0);
    }

    function test_refund_revertsForWrongCaller() public {
        uint256 id = _register();
        _pay(id, JOB);
        vm.prank(creator);
        reg.revoke(id);
        address[2] memory callers = [stranger, creator];
        for (uint256 i; i < callers.length; i++) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.NotPayerOrService.selector, JOB, callers[i]));
            reg.refund(JOB);
        }
    }

    function test_refund_revertsTwiceAndAfterSettle() public {
        uint256 id = _register();
        _pay(id, _j(1));
        _pay(id, _j(2));
        _settle(_j(2), _h(2));
        vm.prank(creator);
        reg.revoke(id);

        vm.startPrank(brandWallet);
        reg.refund(_j(1));
        vm.expectRevert(
            abi.encodeWithSelector(FaceprintRegistry.JobNotPaid.selector, _j(1), FaceprintRegistry.JobState.Refunded)
        );
        reg.refund(_j(1));
        vm.expectRevert(
            abi.encodeWithSelector(FaceprintRegistry.JobNotPaid.selector, _j(2), FaceprintRegistry.JobState.Settled)
        );
        reg.refund(_j(2)); // revoke after settle never claws back a paid render
        vm.stopPrank();
        assertEq(usd.balanceOf(creator), PRICE);
    }

    // ========================================================= cap (both)
    function test_cap_countsReservedEscrowJobs() public {
        uint256 id = _register();
        for (uint256 i = 1; i <= CAP; i++) {
            _pay(id, _j(i));
        }
        assertEq(uint8(reg.renderStatus(id, F11)), uint8(FaceprintRegistry.Status.CapReached));

        vm.prank(brandWallet);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.RenderCapReached.selector, id, CAP));
        reg.pay(id, _j(99), PRICE, F11);
        vm.prank(service);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.RenderCapReached.selector, id, CAP));
        reg.settleDirect(id, brandWallet, PRICE, _h(99), PROMPT, F11);

        // a reserved job can still settle: its slot was taken at pay time
        _settle(_j(1), _h(1));
        // a refund frees its slot again
        vm.warp(block.timestamp + reg.REFUND_DELAY());
        vm.prank(brandWallet);
        reg.refund(_j(2));
        assertTrue(reg.isRenderable(id, F11));
        _pay(id, _j(4));
    }

    function test_cap_directPath() public {
        uint256 id = _register();
        for (uint256 i = 1; i <= CAP; i++) {
            _settleDirect(id, _h(i));
        }
        vm.prank(service);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.RenderCapReached.selector, id, CAP));
        reg.settleDirect(id, brandWallet, PRICE, _h(99), PROMPT, F11);
        vm.prank(brandWallet);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.RenderCapReached.selector, id, CAP));
        reg.pay(id, JOB, PRICE, F11);
    }

    // ======================================================== direct path
    function test_settleDirect_paysCreatorAndStoresReceipt() public {
        uint256 id = _register();
        bytes32 h = _h(1);
        uint256 serviceBefore = usd.balanceOf(service);

        vm.expectEmit(true, true, true, true);
        emit FaceprintRegistry.RenderSettled(1, id, brandWallet, bytes32(0), PRICE, F11, h, PROMPT, false);
        uint256 rid = _settleDirect(id, h);

        assertEq(usd.balanceOf(creator), PRICE);
        assertEq(usd.balanceOf(service), serviceBefore - PRICE);
        assertEq(usd.balanceOf(address(reg)), 0, "direct path never holds funds");
        assertEq(reg.getLicence(id).renderCount, 1);
        FaceprintRegistry.Receipt memory r = reg.getReceipt(rid);
        assertEq(r.payer, brandWallet);
        assertEq(r.format, F11);
        assertEq(r.renderHash, h);
        assertEq(r.promptHash, PROMPT);
        assertFalse(r.selfPaid);
    }

    // ---------------------------------------------- one account, both roles
    // A single user account can hold a licence on its own face and also run a
    // brand agent. Paying for its own face is allowed and flagged, not blocked.

    function test_selfPaid_escrowAllowedAndFlagged() public {
        uint256 id = _register();
        usd.mint(creator, 1e6);
        vm.prank(creator);
        usd.approve(address(reg), type(uint256).max);
        uint256 before = usd.balanceOf(creator);

        vm.expectEmit(true, true, true, true);
        emit FaceprintRegistry.JobPaid(JOB, id, creator, PRICE, F11, true);
        vm.prank(creator);
        reg.pay(id, JOB, PRICE, F11);
        assertTrue(reg.getJob(JOB).selfPaid);

        bytes32 h = _h(1);
        vm.expectEmit(true, true, true, true);
        emit FaceprintRegistry.RenderSettled(1, id, creator, JOB, PRICE, F11, h, PROMPT, true);
        uint256 rid = _settle(JOB, h);

        assertTrue(reg.getReceipt(rid).selfPaid);
        assertEq(reg.getReceipt(rid).payer, creator);
        assertEq(usd.balanceOf(creator), before, "self-paid render nets to zero for the account");
        assertEq(reg.getLicence(id).renderCount, 1, "counts against the cap like any render");
    }

    function test_selfPaid_refundGoesBackToSameAccount() public {
        uint256 id = _register();
        usd.mint(creator, 1e6);
        vm.startPrank(creator);
        usd.approve(address(reg), type(uint256).max);
        reg.pay(id, JOB, PRICE, F11);
        reg.revoke(id);
        reg.refund(JOB);
        vm.stopPrank();
        assertEq(usd.balanceOf(creator), 1e6);
        assertEq(uint8(_state(JOB)), uint8(FaceprintRegistry.JobState.Refunded));
    }

    function test_selfPaid_directPathFlagged() public {
        uint256 id = _register();
        bytes32 h = _h(1);
        vm.expectEmit(true, true, true, true);
        emit FaceprintRegistry.RenderSettled(1, id, creator, bytes32(0), PRICE, F11, h, PROMPT, true);
        vm.prank(service);
        uint256 rid = reg.settleDirect(id, creator, PRICE, h, PROMPT, F11);
        assertTrue(reg.getReceipt(rid).selfPaid);
    }

    function test_selfPaid_onlyForThatLicencesCreator() public {
        uint256 id = _register(); // creator's licence
        vm.prank(otherCreator);
        uint256 otherId = reg.registerLicence(address(usd), PRICE, CAP, F11, DNL_HASH, DNL_URI, expiry);
        usd.mint(creator, 1e6);
        vm.startPrank(creator);
        usd.approve(address(reg), type(uint256).max);
        reg.pay(otherId, _j(1), PRICE, F11); // creator paying someone else's face
        reg.pay(id, _j(2), PRICE, F11); // creator paying their own
        vm.stopPrank();
        assertFalse(reg.getJob(_j(1)).selfPaid);
        assertTrue(reg.getJob(_j(2)).selfPaid);
    }

    function test_settleDirect_acceptsOverpayment() public {
        uint256 id = _register();
        vm.prank(service);
        reg.settleDirect(id, brandWallet, PRICE * 2, _h(1), PROMPT, F916);
        assertEq(usd.balanceOf(creator), PRICE * 2);
    }

    function test_settleDirect_revertsAfterRevoke() public {
        uint256 id = _register();
        _settleDirect(id, _h(1));
        vm.prank(creator);
        reg.revoke(id);
        vm.prank(service);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.LicenceIsRevoked.selector, id));
        reg.settleDirect(id, brandWallet, PRICE, _h(2), PROMPT, F11);
        assertEq(usd.balanceOf(creator), PRICE, "only the pre-revoke render was paid");
    }

    function test_settleDirect_revertsAtAndAfterExpiry() public {
        uint256 id = _register();
        vm.warp(expiry - 1);
        _settleDirect(id, _h(1));
        vm.warp(expiry);
        vm.prank(service);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.LicenceExpired.selector, id, expiry));
        reg.settleDirect(id, brandWallet, PRICE, _h(2), PROMPT, F11);
    }

    function test_settleDirect_revertsOnWrongFormat() public {
        uint256 id = _register(F11);
        uint8[4] memory bad = [F169, F916, F916 | F11, uint8(8)];
        for (uint256 i; i < bad.length; i++) {
            vm.prank(service);
            vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.FormatNotAllowed.selector, id, bad[i]));
            reg.settleDirect(id, brandWallet, PRICE, _h(1), PROMPT, bad[i]);
        }
    }

    function test_settleDirect_revertsForNonServiceOrRemovedService() public {
        uint256 id = _register();
        vm.prank(brandWallet);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.NotService.selector, brandWallet));
        reg.settleDirect(id, brandWallet, PRICE, _h(1), PROMPT, F11);

        vm.prank(owner);
        reg.setService(service, false);
        vm.prank(service);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.NotService.selector, service));
        reg.settleDirect(id, brandWallet, PRICE, _h(1), PROMPT, F11);
    }

    function test_settleDirect_revertsOnBadInputs() public {
        uint256 id = _register();
        vm.startPrank(service);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.Underpaid.selector, PRICE - 1, PRICE));
        reg.settleDirect(id, brandWallet, PRICE - 1, _h(1), PROMPT, F11);
        vm.expectRevert(FaceprintRegistry.ZeroAddress.selector);
        reg.settleDirect(id, address(0), PRICE, _h(1), PROMPT, F11);
        vm.expectRevert(FaceprintRegistry.InvalidRenderHash.selector);
        reg.settleDirect(id, brandWallet, PRICE, bytes32(0), PROMPT, F11);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.LicenceNotFound.selector, 7));
        reg.settleDirect(7, brandWallet, PRICE, _h(1), PROMPT, F11);
        vm.stopPrank();
    }

    function test_duplicateRenderAcrossPaths() public {
        uint256 id = _register();
        uint256 rid = _settleDirect(id, _h(1));
        _pay(id, JOB);
        vm.prank(service);
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.RenderAlreadySettled.selector, _h(1), rid));
        reg.settle(JOB, _h(1), PROMPT);
    }

    // ========================================================= reentrancy
    function _hostileSetup() internal returns (ReentrantToken bad, uint256 id) {
        bad = new ReentrantToken();
        vm.prank(owner);
        reg.setTokenAllowed(address(bad), true);
        vm.prank(creator);
        id = reg.registerLicence(address(bad), PRICE, CAP, F11, DNL_HASH, DNL_URI, expiry);
        bad.mint(brandWallet, 1e6);
        vm.prank(brandWallet);
        bad.approve(address(reg), type(uint256).max);
    }

    function test_reentrancy_refundCannotReenter() public {
        (ReentrantToken bad, uint256 id) = _hostileSetup();
        _pay(id, JOB);
        vm.prank(creator);
        reg.revoke(id);
        bad.arm(reg, abi.encodeCall(FaceprintRegistry.refund, (JOB)));

        vm.prank(brandWallet);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        reg.refund(JOB);
        assertEq(uint8(_state(JOB)), uint8(FaceprintRegistry.JobState.Paid), "rolled back");
        assertEq(bad.balanceOf(address(reg)), PRICE);
    }

    function test_reentrancy_settleCannotReenter() public {
        (ReentrantToken bad, uint256 id) = _hostileSetup();
        _pay(id, JOB);
        // Make the token a service so the re-entry gets past onlyService and hits the guard itself.
        vm.prank(owner);
        reg.setService(address(bad), true);
        bad.arm(reg, abi.encodeCall(FaceprintRegistry.settle, (JOB, _h(2), PROMPT)));
        vm.prank(service);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        reg.settle(JOB, _h(1), PROMPT);
    }

    function test_reentrancy_payCannotReenter() public {
        (ReentrantToken bad, uint256 id) = _hostileSetup();
        bad.arm(reg, abi.encodeCall(FaceprintRegistry.pay, (id, _j(2), PRICE, F11)));
        vm.prank(brandWallet);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        reg.pay(id, JOB, PRICE, F11);
    }

    // ============================================================== fuzz
    function testFuzz_escrow_settlePaysExactAmount(uint256 amount) public {
        amount = bound(amount, PRICE, 1_000e6);
        uint256 id = _register();
        vm.prank(brandWallet);
        reg.pay(id, JOB, amount, F11);
        _settle(JOB, _h(1));
        assertEq(usd.balanceOf(creator), amount);
        assertEq(usd.balanceOf(address(reg)), 0);
    }

    function testFuzz_refund_onlyAfterDelay(uint64 elapsed) public {
        elapsed = uint64(bound(elapsed, 0, 2 hours));
        uint256 id = _register();
        _pay(id, JOB);
        uint64 delay = reg.REFUND_DELAY(); // read before prank: a view call would consume it
        vm.warp(block.timestamp + elapsed);
        vm.prank(brandWallet);
        if (elapsed < delay) {
            vm.expectRevert();
            reg.refund(JOB);
        } else {
            reg.refund(JOB);
            assertEq(uint8(_state(JOB)), uint8(FaceprintRegistry.JobState.Refunded));
        }
    }

    function testFuzz_settleDirect_paysExactAmount(uint256 amount) public {
        amount = bound(amount, PRICE, 1_000e6);
        uint256 id = _register();
        vm.prank(service);
        reg.settleDirect(id, brandWallet, amount, _h(1), PROMPT, F11);
        assertEq(usd.balanceOf(creator), amount);
    }

    /// Escrow is always fully backed: balance == sum of Paid jobs.
    function testFuzz_escrowSolvency(uint8 n, uint8 settleMask, uint8 refundMask) public {
        n = uint8(bound(n, 1, CAP));
        uint256 id = _register();
        for (uint256 i; i < n; i++) {
            _pay(id, _j(i));
        }
        vm.warp(block.timestamp + reg.REFUND_DELAY());
        uint256 outstanding = uint256(n) * PRICE;
        for (uint256 i; i < n; i++) {
            if (settleMask & (1 << i) != 0) {
                _settle(_j(i), _h(i));
                outstanding -= PRICE;
            } else if (refundMask & (1 << i) != 0) {
                vm.prank(brandWallet);
                reg.refund(_j(i));
                outstanding -= PRICE;
            }
        }
        assertEq(usd.balanceOf(address(reg)), outstanding);
    }

    // ============================================================== views
    function test_renderStatus_reasons() public {
        assertEq(uint8(reg.renderStatus(1, F11)), uint8(FaceprintRegistry.Status.NotFound));
        uint256 id = _register(F11);
        assertEq(uint8(reg.renderStatus(id, F11)), uint8(FaceprintRegistry.Status.Renderable));
        assertEq(uint8(reg.renderStatus(id, F169)), uint8(FaceprintRegistry.Status.FormatNotAllowed));
        assertFalse(reg.isRenderable(id, F169));
        vm.warp(expiry);
        assertEq(uint8(reg.renderStatus(id, F11)), uint8(FaceprintRegistry.Status.Expired));
        vm.prank(creator);
        reg.revoke(id);
        assertEq(uint8(reg.renderStatus(id, F11)), uint8(FaceprintRegistry.Status.Revoked));
    }

    function test_getLicence_revertsOnUnknown() public {
        vm.expectRevert(abi.encodeWithSelector(FaceprintRegistry.LicenceNotFound.selector, 1));
        reg.getLicence(1);
    }

    // ============================================================== admin
    function test_admin_onlyOwner() public {
        vm.startPrank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        reg.setService(stranger, true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        reg.setTokenAllowed(address(usd), false);
        vm.stopPrank();
    }

    function test_admin_rejectsZeroAddressAndEmits() public {
        vm.startPrank(owner);
        vm.expectRevert(FaceprintRegistry.ZeroAddress.selector);
        reg.setService(address(0), true);
        vm.expectRevert(FaceprintRegistry.ZeroAddress.selector);
        reg.setTokenAllowed(address(0), true);
        vm.expectEmit(true, false, false, true);
        emit FaceprintRegistry.ServiceSet(stranger, true);
        reg.setService(stranger, true);
        vm.expectEmit(true, false, false, true);
        emit FaceprintRegistry.TokenAllowedSet(address(usd), false);
        reg.setTokenAllowed(address(usd), false);
        vm.stopPrank();
    }

    function test_disallowingTokenDoesNotStrandExistingLicence() public {
        uint256 id = _register();
        _pay(id, JOB);
        vm.prank(owner);
        reg.setTokenAllowed(address(usd), false);
        _settle(JOB, _h(1)); // existing consent and escrow keep working
        _settleDirect(id, _h(2));
        assertEq(usd.balanceOf(creator), 2 * PRICE);
    }
}
