const { expect } = require("chai");
const { ethers } = require("hardhat");

describe("AssetRegistry (R1-R14)", function () {
  let registry;
  let admin, alice, bob, charlie;

  beforeEach(async function () {
    [admin, alice, bob, charlie] = await ethers.getSigners();
    const AssetRegistry = await ethers.getContractFactory("AssetRegistry");
    registry = await AssetRegistry.deploy();
    await registry.waitForDeployment();
  });

  it("R1 & R2: Admin can issue unique asset with ACTIVE status and query owner", async function () {
    await expect(registry.connect(admin).issue("A1", alice.address))
      .to.emit(registry, "AssetIssued");

    const [uuid, owner, status] = await registry.getAsset("A1");
    expect(uuid).to.equal("A1");
    expect(owner).to.equal(alice.address);
    expect(status).to.equal(0n); // ACTIVE
    expect(await registry.getOwner("A1")).to.equal(alice.address);
  });

  it("R1: Non-admin cannot issue assets and duplicate UUID is rejected", async function () {
    await expect(
      registry.connect(alice).issue("A1", alice.address)
    ).to.be.revertedWith("Only admin can issue assets");

    await registry.connect(admin).issue("A1", alice.address);
    await expect(
      registry.connect(admin).issue("A1", bob.address)
    ).to.be.revertedWith("Asset with this UUID already exists");
  });

  it("R3 & R4: Owner can transfer ACTIVE asset; non-owner transfer is rejected", async function () {
    await registry.connect(admin).issue("A1", alice.address);

    await expect(registry.connect(alice).transfer("A1", bob.address))
      .to.emit(registry, "AssetTransferred");

    expect(await registry.getOwner("A1")).to.equal(bob.address);

    await expect(
      registry.connect(charlie).transfer("A1", charlie.address)
    ).to.be.revertedWith("Only current owner can transfer");

    expect(await registry.getOwner("A1")).to.equal(bob.address);
  });

  it("R5 & R6: Owner can redeem ACTIVE asset; further redeem or transfer is rejected", async function () {
    await registry.connect(admin).issue("A1", alice.address);
    await registry.connect(alice).transfer("A1", bob.address);

    await expect(registry.connect(bob).redeem("A1"))
      .to.emit(registry, "AssetRedeemed");

    const [, owner, status] = await registry.getAsset("A1");
    expect(owner).to.equal(bob.address);
    expect(status).to.equal(1n); // REDEEMED

    await expect(
      registry.connect(bob).redeem("A1")
    ).to.be.revertedWith("Asset is already redeemed");

    await expect(
      registry.connect(bob).transfer("A1", charlie.address)
    ).to.be.revertedWith("Cannot transfer redeemed asset");

    const [, ownerAfter, statusAfter] = await registry.getAsset("A1");
    expect(ownerAfter).to.equal(bob.address);
    expect(statusAfter).to.equal(1n);
  });

  it("R9: Full chronological history stored on-chain (getHistory)", async function () {
    await registry.connect(admin).issue("A3", alice.address);
    await registry.connect(admin).issue("OTHER", bob.address);
    await registry.connect(alice).transfer("A3", bob.address);
    await registry.connect(bob).transfer("A3", charlie.address);
    await registry.connect(charlie).redeem("A3");

    const history = await registry.getHistory("A3");
    expect(history.length).to.equal(4);

    const ZERO = ethers.ZeroAddress;
    const expected = [
      [0n, ZERO, alice.address], // ISSUE -> Alice
      [1n, alice.address, bob.address], // TRANSFER Alice -> Bob
      [1n, bob.address, charlie.address], // TRANSFER Bob -> Charlie
      [2n, charlie.address, ZERO], // REDEEM by Charlie
    ];
    const ids = new Set();
    history.forEach((op, i) => {
      expect(op.opType).to.equal(expected[i][0]);
      expect(op.from).to.equal(expected[i][1]);
      expect(op.to).to.equal(expected[i][2]);
      ids.add(op.opId);
      if (i > 0) expect(op.opId > history[i - 1].opId).to.equal(true);
    });
    expect(ids.size).to.equal(4); // unique operation identifiers

    const [, owner, status] = await registry.getAsset("A3");
    expect(owner).to.equal(charlie.address);
    expect(status).to.equal(1n);
  });

  it("R9: Events can be filtered per asset via indexed uuid topic", async function () {
    await registry.connect(admin).issue("A3", alice.address);
    await registry.connect(admin).issue("A4", alice.address);
    await registry.connect(alice).transfer("A3", bob.address);

    const issuedA3 = await registry.queryFilter(registry.filters.AssetIssued("A3"));
    const transferredA3 = await registry.queryFilter(registry.filters.AssetTransferred("A3"));
    expect(issuedA3.length).to.equal(1);
    expect(issuedA3[0].args.uuid).to.equal("A3");
    expect(transferredA3.length).to.equal(1);
    expect(transferredA3[0].args.to).to.equal(bob.address);
  });

  it("R6: Rejected operations do not add history entries", async function () {
    await registry.connect(admin).issue("A1", alice.address);
    await registry.connect(alice).redeem("A1");
    await expect(registry.connect(alice).redeem("A1")).to.be.reverted;
    await expect(registry.connect(alice).transfer("A1", bob.address)).to.be.reverted;
    await expect(registry.connect(charlie).transfer("A1", charlie.address)).to.be.reverted;
    expect((await registry.getHistory("A1")).length).to.equal(2);
  });
});

