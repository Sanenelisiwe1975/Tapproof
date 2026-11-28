// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title TabProof — bonded running tabs settled with off-chain EIP-712 vouchers.
/// @notice A trader opens a tab with a supplier and posts an AVAX bond. The trader
///         signs vouchers carrying the RUNNING total owed; the supplier (or anyone)
///         redeems the latest one and receives the delta since the last redemption.
///         Signing two conflicting vouchers is provable fraud and forfeits the bond.
contract TabProof is EIP712, ReentrancyGuard {
    // ------------------------------------------------------------------ types

    struct Voucher {
        uint256 tabId;
        uint256 nonce;
        uint256 total;
        bytes signature;
    }

    struct Tab {
        address trader;
        address supplier;
        uint256 bond;      // total AVAX ever deposited
        uint256 paid;      // total AVAX paid out to the supplier
        uint256 lastNonce; // highest redeemed voucher nonce
        uint64 closeAt;    // 0 = not closing; else end of challenge window
        bool closed;
    }

    bytes32 public constant VOUCHER_TYPEHASH =
        keccak256("Voucher(uint256 tabId,uint256 nonce,uint256 total)");

    uint8 internal constant FRAUD_EQUIVOCATION = 1;
    uint8 internal constant FRAUD_ROLLBACK = 2;

    // ------------------------------------------------------------------ state

    uint64 public immutable challengePeriod;
    uint256 public nextTabId = 1;
    mapping(uint256 => Tab) public tabs;

    // ----------------------------------------------------------------- events

    event TabOpened(uint256 tabId, address trader, address supplier, uint256 bond);
    event VoucherRedeemed(uint256 tabId, uint256 nonce, uint256 total, uint256 payout, uint256 shortfall);
    event CloseRequested(uint256 tabId, uint256 closeAt);
    event TabClosed(uint256 tabId, uint256 refundedToTrader);
    event TraderSlashed(uint256 tabId, address reporter, uint256 slashedToSupplier, uint8 fraudType);

    // ----------------------------------------------------------------- errors

    error ZeroAddress();
    error ZeroValue();
    error TabNotFound();
    error TabIsClosed();
    error ChallengeWindowOver();
    error ChallengeWindowOpen();
    error AlreadyClosing();
    error NotTrader();
    error StaleNonce();
    error TotalBelowPaid();
    error InvalidSignature();
    error TabMismatch();
    error NotFraud();
    error TransferFailed();

    constructor(uint64 challengePeriod_) EIP712("TabProof", "1") {
        challengePeriod = challengePeriod_;
    }

    // ---------------------------------------------------------------- trader

    function openTab(address supplier) external payable returns (uint256 tabId) {
        if (supplier == address(0)) revert ZeroAddress();
        if (msg.value == 0) revert ZeroValue();
        tabId = nextTabId++;
        Tab storage t = tabs[tabId];
        t.trader = msg.sender;
        t.supplier = supplier;
        t.bond = msg.value;
        emit TabOpened(tabId, msg.sender, supplier, msg.value);
    }

    function topUp(uint256 tabId) external payable {
        Tab storage t = _liveTab(tabId);
        if (msg.value == 0) revert ZeroValue();
        t.bond += msg.value;
    }

    function requestClose(uint256 tabId) external {
        Tab storage t = _liveTab(tabId);
        if (msg.sender != t.trader) revert NotTrader();
        if (t.closeAt != 0) revert AlreadyClosing();
        uint64 closeAt = uint64(block.timestamp) + challengePeriod;
        t.closeAt = closeAt;
        emit CloseRequested(tabId, closeAt);
    }

    /// @notice Refund the unspent bond to the trader. The supplier may release the
    ///         trader at any time; everyone else must wait for the window to end.
    function finalizeClose(uint256 tabId) external nonReentrant {
        Tab storage t = _liveTab(tabId);
        if (msg.sender != t.supplier) {
            if (t.closeAt == 0 || block.timestamp < t.closeAt) revert ChallengeWindowOpen();
        }
        uint256 refund = t.bond - t.paid;
        t.closed = true;
        emit TabClosed(tabId, refund);
        _send(t.trader, refund);
    }

    // -------------------------------------------------------------- supplier

    function redeem(Voucher calldata v) external nonReentrant {
        Tab storage t = _liveTab(v.tabId);
        if (t.closeAt != 0 && block.timestamp >= t.closeAt) revert ChallengeWindowOver();
        if (v.nonce <= t.lastNonce) revert StaleNonce();
        if (v.total < t.paid) revert TotalBelowPaid();
        if (!_signedByTrader(t.trader, v)) revert InvalidSignature();

        (uint256 payout, uint256 shortfall) = _payout(t, v.total);
        t.lastNonce = v.nonce;
        t.paid += payout;

        emit VoucherRedeemed(v.tabId, v.nonce, v.total, payout, shortfall);
        _send(t.supplier, payout);
    }

    /// @notice Submit two trader-signed vouchers for the same tab that contradict
    ///         each other. The whole remaining bond goes to the supplier.
    function proveFraud(Voucher calldata a, Voucher calldata b) external nonReentrant {
        if (a.tabId != b.tabId) revert TabMismatch();
        Tab storage t = _liveTab(a.tabId);
        if (!_signedByTrader(t.trader, a) || !_signedByTrader(t.trader, b)) revert InvalidSignature();

        uint8 fraudType;
        if (a.nonce == b.nonce) {
            if (a.total == b.total) revert NotFraud();
            fraudType = FRAUD_EQUIVOCATION;
        } else {
            (Voucher calldata lo, Voucher calldata hi) = a.nonce < b.nonce ? (a, b) : (b, a);
            if (hi.total >= lo.total) revert NotFraud();
            fraudType = FRAUD_ROLLBACK;
        }

        uint256 slashed = t.bond - t.paid;
        t.paid = t.bond;
        t.closed = true;

        emit TraderSlashed(a.tabId, msg.sender, slashed, fraudType);
        emit TabClosed(a.tabId, 0);
        _send(t.supplier, slashed);
    }

    // ------------------------------------------------------------------ views

    function available(uint256 tabId) external view returns (uint256) {
        Tab storage t = tabs[tabId];
        if (t.closed) return 0;
        return t.bond - t.paid;
    }

    function checkVoucher(Voucher calldata v)
        external
        view
        returns (bool valid, uint256 payout, string memory reason)
    {
        Tab storage t = tabs[v.tabId];
        if (t.trader == address(0)) return (false, 0, "tab not found");
        if (t.closed) return (false, 0, "tab closed");
        if (t.closeAt != 0 && block.timestamp >= t.closeAt) return (false, 0, "challenge window over");
        if (v.nonce <= t.lastNonce) return (false, 0, "stale nonce");
        if (v.total < t.paid) return (false, 0, "total below paid");
        if (!_signedByTrader(t.trader, v)) return (false, 0, "invalid signature");
        (payout, ) = _payout(t, v.total);
        return (true, payout, "");
    }

    function voucherDigest(uint256 tabId, uint256 nonce, uint256 total) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(VOUCHER_TYPEHASH, tabId, nonce, total)));
    }

    // --------------------------------------------------------------- internal

    function _liveTab(uint256 tabId) internal view returns (Tab storage t) {
        t = tabs[tabId];
        if (t.trader == address(0)) revert TabNotFound();
        if (t.closed) revert TabIsClosed();
    }

    function _signedByTrader(address trader, Voucher calldata v) internal view returns (bool) {
        (address signer, ECDSA.RecoverError err, ) =
            ECDSA.tryRecover(voucherDigest(v.tabId, v.nonce, v.total), v.signature);
        return err == ECDSA.RecoverError.NoError && signer == trader;
    }

    /// @dev owed = total - paid, capped at what is left of the bond.
    function _payout(Tab storage t, uint256 total) internal view returns (uint256 payout, uint256 shortfall) {
        uint256 owed = total - t.paid;
        uint256 remaining = t.bond - t.paid;
        payout = owed > remaining ? remaining : owed;
        shortfall = owed - payout;
    }

    function _send(address to, uint256 amount) internal {
        if (amount == 0) return;
        (bool ok, ) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
