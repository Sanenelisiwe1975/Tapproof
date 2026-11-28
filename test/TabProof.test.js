const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time, loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { anyValue } = require("@nomicfoundation/hardhat-chai-matchers/withArgs");

const PERIOD = 300n;
const E = (n) => ethers.parseEther(String(n));
const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

const TYPES = {
  Voucher: [
    { name: "tabId", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "total", type: "uint256" },
  ],
};

async function domainOf(contract) {
  const { chainId } = await ethers.provider.getNetwork();
  return { name: "TabProof", version: "1", chainId, verifyingContract: await contract.getAddress() };
}

async function sign(contract, signer, tabId, nonce, total) {
  const signature = await signer.signTypedData(await domainOf(contract), TYPES, { tabId, nonce, total });
  return { tabId, nonce, total, signature };
}

// Sends `txPromise` once and asserts both an event and a balance change on it.
async function expectEmitAndPay(txPromise, contract, event, args, payee, amount) {
  const tx = await txPromise;
  await expect(tx).to.emit(contract, event).withArgs(...args);
  await expect(tx).to.changeEtherBalance(payee, amount);
}

async function deploy() {
  const [deployer, trader, supplier, stranger] = await ethers.getSigners();
  const tp = await (await ethers.getContractFactory("TabProof")).deploy(PERIOD);
  // Tab 1 belongs to the deployer (proves ids start at 1); tests use the trader's tab 2.
  await tp.openTab(supplier.address, { value: E(10) });
  const tpT = tp.connect(trader);
  await tpT.openTab(supplier.address, { value: E(10) });
  return { tp, tpT, deployer, trader, supplier, stranger, tabId: 2n };
}

describe("TabProof", () => {
  describe("happy path", () => {
    it("open, redeem #1, skip to #3 pays only the delta, close + refund after window", async () => {
      const { tp, tpT, trader, supplier, stranger, tabId } = await loadFixture(deploy);

      const t = await tp.tabs(tabId);
      expect(t.trader).to.equal(trader.address);
      expect(t.supplier).to.equal(supplier.address);
      expect(t.bond).to.equal(E(10));
      expect(await tp.available(tabId)).to.equal(E(10));

      const v1 = await sign(tp, trader, tabId, 1n, E(2));
      expect(await tp.checkVoucher(v1)).to.deep.equal([true, E(2), ""]);
      await expectEmitAndPay(tp.connect(stranger).redeem(v1), tp, "VoucherRedeemed",
        [tabId, 1n, E(2), E(2), 0n], supplier, E(2));

      // #2 is signed but never submitted; #3 carries the running total.
      await sign(tp, trader, tabId, 2n, E(3));
      const v3 = await sign(tp, trader, tabId, 3n, E(5));
      await expect(tp.connect(supplier).redeem(v3)).to.changeEtherBalance(supplier, E(3));

      const after = await tp.tabs(tabId);
      expect(after.paid).to.equal(E(5));
      expect(after.lastNonce).to.equal(3n);
      expect(await tp.available(tabId)).to.equal(E(5));

      await expect(tpT.requestClose(tabId)).to.emit(tp, "CloseRequested");
      await time.increase(PERIOD);
      await expectEmitAndPay(tp.connect(stranger).finalizeClose(tabId), tp, "TabClosed",
        [tabId, E(5)], trader, E(5));
      expect((await tp.tabs(tabId)).closed).to.equal(true);
      expect(await tp.available(tabId)).to.equal(0n);
    });

    it("tab ids start at 1", async () => {
      const { tp, deployer } = await loadFixture(deploy);
      expect((await tp.tabs(1)).trader).to.equal(deployer.address);
    });

    it("caps payout at the remaining bond, reports the shortfall, and top-up lets it be claimed", async () => {
      const { tp, tpT, trader, supplier, tabId } = await loadFixture(deploy);
      const v1 = await sign(tp, trader, tabId, 1n, E(12));
      expect((await tp.checkVoucher(v1))[1]).to.equal(E(10));
      await expectEmitAndPay(tp.redeem(v1), tp, "VoucherRedeemed",
        [tabId, 1n, E(12), E(10), E(2)], supplier, E(10));
      await tpT.topUp(tabId, { value: E(5) });
      const v2 = await sign(tp, trader, tabId, 2n, E(12));
      await expect(tp.redeem(v2)).to.changeEtherBalance(supplier, E(2));
      expect(await tp.available(tabId)).to.equal(E(3));
    });
  });

  describe("voucher validation", () => {
    it("rejects replay and older nonces", async () => {
      const { tp, trader, tabId } = await loadFixture(deploy);
      const v1 = await sign(tp, trader, tabId, 1n, E(1));
      const v2 = await sign(tp, trader, tabId, 2n, E(2));
      await tp.redeem(v2);
      await expect(tp.redeem(v2)).to.be.revertedWithCustomError(tp, "StaleNonce");
      await expect(tp.redeem(v1)).to.be.revertedWithCustomError(tp, "StaleNonce");
      expect((await tp.checkVoucher(v2))[2]).to.equal("stale nonce");
    });

    it("rejects a voucher signed by someone other than the trader", async () => {
      const { tp, supplier, tabId } = await loadFixture(deploy);
      const v = await sign(tp, supplier, tabId, 1n, E(10));
      await expect(tp.redeem(v)).to.be.revertedWithCustomError(tp, "InvalidSignature");
      expect(await tp.checkVoucher(v)).to.deep.equal([false, 0n, "invalid signature"]);
    });

    it("rejects a tampered total", async () => {
      const { tp, trader, tabId } = await loadFixture(deploy);
      const v = await sign(tp, trader, tabId, 1n, E(1));
      await expect(tp.redeem({ ...v, total: E(9) })).to.be.revertedWithCustomError(tp, "InvalidSignature");
    });

    it("rejects malformed signatures (checkVoucher doesn't revert)", async () => {
      const { tp, trader, tabId } = await loadFixture(deploy);
      const v = await sign(tp, trader, tabId, 1n, E(1));
      const bad = { ...v, signature: "0x1234" };
      await expect(tp.redeem(bad)).to.be.revertedWithCustomError(tp, "InvalidSignature");
      expect((await tp.checkVoucher(bad))[0]).to.equal(false);
    });

    it("rejects a voucher moved to another tab", async () => {
      const { tp, tpT, trader, supplier, tabId } = await loadFixture(deploy);
      await tpT.openTab(supplier.address, { value: E(10) }); // tab 3: same trader + supplier
      const v = await sign(tp, trader, tabId, 1n, E(4));
      await expect(tp.redeem({ ...v, tabId: 3n })).to.be.revertedWithCustomError(tp, "InvalidSignature");
    });

    it("rejects a voucher signed for another deployment", async () => {
      const { tp, trader, supplier, tabId } = await loadFixture(deploy);
      const tp2 = await (await ethers.getContractFactory("TabProof")).deploy(PERIOD);
      await tp2.openTab(supplier.address, { value: E(1) });                   // tab 1
      await tp2.connect(trader).openTab(supplier.address, { value: E(10) });  // tab 2 mirrors tp
      const v = await sign(tp, trader, tabId, 1n, E(4));
      await expect(tp2.redeem(v)).to.be.revertedWithCustomError(tp2, "InvalidSignature");
    });

    it("voucherDigest matches the off-chain EIP-712 hash", async () => {
      const { tp, tabId } = await loadFixture(deploy);
      const expected = ethers.TypedDataEncoder.hash(await domainOf(tp), TYPES, { tabId, nonce: 7n, total: E(3) });
      expect(await tp.voucherDigest(tabId, 7n, E(3))).to.equal(expected);
    });

    it("rejects an unknown tab", async () => {
      const { tp, trader } = await loadFixture(deploy);
      const v = await sign(tp, trader, 99n, 1n, E(1));
      await expect(tp.redeem(v)).to.be.revertedWithCustomError(tp, "TabNotFound");
      expect((await tp.checkVoucher(v))[2]).to.equal("tab not found");
    });
  });

  describe("closing", () => {
    it("trader can't withdraw before the window ends", async () => {
      const { tp, tpT, tabId } = await loadFixture(deploy);
      await expect(tpT.finalizeClose(tabId)).to.be.revertedWithCustomError(tp, "ChallengeWindowOpen");
      await tpT.requestClose(tabId);
      await expect(tpT.finalizeClose(tabId)).to.be.revertedWithCustomError(tp, "ChallengeWindowOpen");
      await time.increase(PERIOD - 10n);
      await expect(tpT.finalizeClose(tabId)).to.be.revertedWithCustomError(tp, "ChallengeWindowOpen");
      await expect(tpT.requestClose(tabId)).to.be.revertedWithCustomError(tp, "AlreadyClosing");
    });

    it("only the trader can request close", async () => {
      const { tp, supplier, tabId } = await loadFixture(deploy);
      await expect(tp.connect(supplier).requestClose(tabId)).to.be.revertedWithCustomError(tp, "NotTrader");
    });

    it("supplier can still redeem mid-close, but not after the window", async () => {
      const { tp, tpT, trader, supplier, tabId } = await loadFixture(deploy);
      await tpT.requestClose(tabId);
      await time.increase(PERIOD / 2n);
      const v1 = await sign(tp, trader, tabId, 1n, E(4));
      await expect(tp.connect(supplier).redeem(v1)).to.changeEtherBalance(supplier, E(4));
      await time.increase(PERIOD);
      const v2 = await sign(tp, trader, tabId, 2n, E(5));
      await expect(tp.redeem(v2)).to.be.revertedWithCustomError(tp, "ChallengeWindowOver");
      await expect(tpT.finalizeClose(tabId)).to.changeEtherBalance(trader, E(6));
    });

    it("supplier can release the trader early", async () => {
      const { tp, trader, supplier, tabId } = await loadFixture(deploy);
      await expect(tp.connect(supplier).finalizeClose(tabId)).to.changeEtherBalance(trader, E(10));
      await expect(tp.connect(supplier).finalizeClose(tabId)).to.be.revertedWithCustomError(tp, "TabIsClosed");
    });

    it("a closed tab rejects redeem and top-up", async () => {
      const { tp, tpT, trader, supplier, tabId } = await loadFixture(deploy);
      await tp.connect(supplier).finalizeClose(tabId);
      const v = await sign(tp, trader, tabId, 1n, E(1));
      await expect(tp.redeem(v)).to.be.revertedWithCustomError(tp, "TabIsClosed");
      await expect(tpT.topUp(tabId, { value: 1n })).to.be.revertedWithCustomError(tp, "TabIsClosed");
    });
  });

  describe("fraud proofs", () => {
    it("slashes on equivocation (same nonce, different totals)", async () => {
      const { tp, trader, supplier, stranger, tabId } = await loadFixture(deploy);
      const a = await sign(tp, trader, tabId, 1n, E(2));
      const b = await sign(tp, trader, tabId, 1n, E(1));
      await expectEmitAndPay(tp.connect(stranger).proveFraud(a, b), tp, "TraderSlashed",
        [tabId, stranger.address, E(10), 1], supplier, E(10));
      expect((await tp.tabs(tabId)).closed).to.equal(true);
      expect(await tp.available(tabId)).to.equal(0n);
    });

    it("slashes on rollback (higher nonce, lower total), in either argument order", async () => {
      const { tp, trader, supplier, tabId } = await loadFixture(deploy);
      const a = await sign(tp, trader, tabId, 1n, E(5));
      const b = await sign(tp, trader, tabId, 2n, E(3));
      await expectEmitAndPay(tp.connect(supplier).proveFraud(b, a), tp, "TraderSlashed",
        [tabId, supplier.address, E(10), 2], supplier, E(10));
    });

    it("slashes the remainder after a partial redemption, during the close window", async () => {
      const { tp, tpT, trader, supplier, tabId } = await loadFixture(deploy);
      const a = await sign(tp, trader, tabId, 1n, E(4));
      await tp.redeem(a); // a was already redeemed
      await tpT.requestClose(tabId);
      const b = await sign(tp, trader, tabId, 2n, E(1)); // rollback
      await expectEmitAndPay(tp.proveFraud(a, b), tp, "TraderSlashed",
        [tabId, anyValue, E(6), 2], supplier, E(6));
      await time.increase(PERIOD);
      await expect(tpT.finalizeClose(tabId)).to.be.revertedWithCustomError(tp, "TabIsClosed");
    });

    it("an honest pair is NOT fraud", async () => {
      const { tp, trader, tabId } = await loadFixture(deploy);
      const a = await sign(tp, trader, tabId, 1n, E(1));
      const b = await sign(tp, trader, tabId, 2n, E(3));
      const c = await sign(tp, trader, tabId, 3n, E(3)); // unchanged total is fine
      await expect(tp.proveFraud(a, b)).to.be.revertedWithCustomError(tp, "NotFraud");
      await expect(tp.proveFraud(b, a)).to.be.revertedWithCustomError(tp, "NotFraud");
      await expect(tp.proveFraud(b, c)).to.be.revertedWithCustomError(tp, "NotFraud");
      await expect(tp.proveFraud(a, a)).to.be.revertedWithCustomError(tp, "NotFraud");
      expect(await tp.available(tabId)).to.equal(E(10));
    });

    it("a forged signature can't frame the trader", async () => {
      const { tp, trader, supplier, tabId } = await loadFixture(deploy);
      const real = await sign(tp, trader, tabId, 1n, E(2));
      const forged = await sign(tp, supplier, tabId, 1n, E(9));
      await expect(tp.proveFraud(real, forged)).to.be.revertedWithCustomError(tp, "InvalidSignature");
      // genuine signature, re-labelled total
      await expect(tp.proveFraud(real, { ...real, total: E(1) })).to.be.revertedWithCustomError(tp, "InvalidSignature");
      // malleated (high-s) copy of a genuine signature
      const sig = ethers.Signature.from(real.signature);
      const highS = ethers.concat([sig.r, ethers.toBeHex(SECP256K1_N - BigInt(sig.s), 32), sig.v === 27 ? "0x1c" : "0x1b"]);
      await expect(tp.proveFraud(real, { ...real, signature: highS })).to.be.revertedWithCustomError(tp, "InvalidSignature");
      expect(await tp.available(tabId)).to.equal(E(10));
    });

    it("rejects vouchers from different tabs", async () => {
      const { tp, tpT, trader, supplier, tabId } = await loadFixture(deploy);
      await tpT.openTab(supplier.address, { value: E(1) });
      const a = await sign(tp, trader, tabId, 1n, E(2));
      const b = await sign(tp, trader, 3n, 1n, E(1));
      await expect(tp.proveFraud(a, b)).to.be.revertedWithCustomError(tp, "TabMismatch");
    });
  });
});
