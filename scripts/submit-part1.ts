import { ethers } from "hardhat";

const EVALUATOR = "0xf1CDF48089003214a4b90594d53E4D1dCC5f8D67";
const TOKEN = "0x72f1d5fF02ff9445c0e32D5B7901631941a9C6F7";

const ANSWERS = [
  { id: 1, fn: "ex1_fundingLink", addr: "0xfc829b91a679edcf1d96fbb2921985453d6f64d4" },
  { id: 2, fn: "ex2_amountFingerprint", addr: "0x3e13a6b8328380e276e0e9a7c471dd3183367cd8" },
  { id: 3, fn: "ex3_timing", addr: "0x45e84ec03c2ec819128bcf43dd566ead4a3f1084" },
  { id: 4, fn: "ex4_gasFunder", addr: "0x4eb3835b9a14ebbb479cacf986b4fb9f7a5c0f1a" },
  { id: 5, fn: "ex5_cluster", addr: "0xD52D1A330eA7De94c379Fad6BbfF56Dd38BD811d" },
] as const;

async function main() {
  const [signer] = await ethers.getSigners();
  const student = await signer.getAddress();
  const evaluator = await ethers.getContractAt("EvaluatorTracing", EVALUATOR, signer);
  const token = await ethers.getContractAt("TDERC20_PRIVACY", TOKEN, signer);

  for (const { id, fn, addr } of ANSWERS) {
    const done = await evaluator.exerciseProgression(student, id);
    if (done) {
      console.log(`Ex ${id}: déjà validé.`);
      continue;
    }

    const ok: boolean = await (evaluator as any)[fn].staticCall(addr);
    if (!ok) {
      throw new Error(`Ex ${id} (${fn}) rejeté en simulation pour ${addr} — aucune tx envoyée.`);
    }

    const tx = await (evaluator as any)[fn](addr);
    const receipt = await tx.wait(2); await new Promise((r) => setTimeout(r, 12000));
    console.log(`Ex ${id} validé ! tx=${receipt?.hash}`);
  }

  const balance = await token.balanceOf(student);
  const decimals = await token.decimals();
  console.log(`\nSolde TD-PRIVACY-101 : ${ethers.formatUnits(balance, decimals)} points`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
