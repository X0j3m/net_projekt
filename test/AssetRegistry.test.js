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

  it("R9: Full chronological history via contract events", async function () {
    await registry.connect(admin).issue("A3", alice.address);
    await registry.connect(alice).transfer("A3", bob.address);
    await registry.connect(bob).transfer("A3", charlie.address);
    await registry.connect(charlie).redeem("A3");

    const issued = await registry.queryFilter(registry.filters.AssetIssued());
    const transferred = await registry.queryFilter(registry.filters.AssetTransferred());
    const redeemed = await registry.queryFilter(registry.filters.AssetRedeemed());

    const allEvents = [...issued, ...transferred, ...redeemed]
      .filter((e) => e.args.uuid === "A3")
      .sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);

    expect(allEvents.length).to.equal(4);
    expect(allEvents[0].fragment.name).to.equal("AssetIssued");
    expect(allEvents[1].fragment.name).to.equal("AssetTransferred");
    expect(allEvents[2].fragment.name).to.equal("AssetTransferred");
    expect(allEvents[3].fragment.name).to.equal("AssetRedeemed");
  });
});
