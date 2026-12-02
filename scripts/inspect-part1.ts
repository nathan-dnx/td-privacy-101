import { ethers } from "hardhat";

const FROM_BLOCK = 12118424;
const EVALUATOR = "0xf1CDF48089003214a4b90594d53E4D1dCC5f8D67";
const NAIVE_MIXER = "0x7b8023629Fb9b737C0831d18632D01173d7b907f";
const FIXED_TIMING = "0x9005A1E9049Cc6eeed1cCd967092A123D1B00421";
const FIXED_CROWD = "0x933035b8305b2821b696BA6ACF96d6aF0A556917";

async function getTransfers(params: Record<string, any>) {
  const all: any[] = [];
  let pageKey: string | undefined = undefined;
  do {
    const res: any = await ethers.provider.send("alchemy_getAssetTransfers", [
      {
        fromBlock: ethers.toQuantity(FROM_BLOCK),
        toBlock: "latest",
        excludeZeroValue: false,
        withMetadata: false,
        order: "asc",
        ...params,
        ...(pageKey ? { pageKey } : {}),
      },
    ]);
    all.push(...(res.transfers ?? []));
    pageKey = res.pageKey;
  } while (pageKey);
  return all;
}

async function main() {
  const [signer] = await ethers.getSigners();
  const student = await signer.getAddress();
  const evaluator = await ethers.getContractAt("EvaluatorTracing", EVALUATOR);
  const naive = await ethers.getContractAt("NaiveMixer", NAIVE_MIXER);
  const timing = await ethers.getContractAt("FixedMixer", FIXED_TIMING);
  const crowd = await ethers.getContractAt("FixedMixer", FIXED_CROWD);

  const setId = await evaluator.setOf(student);
  console.log(`Student: ${student} | Scenario set: ${setId}\n`);

  const challenges: string[] = [];
  for (let i = 1; i <= 5; i++) {
    const ch = await evaluator.getChallenge(i, student);
    const att = await evaluator.attempts(student, i);
    const done = await evaluator.exerciseProgression(student, i);
    challenges.push(ch);
    console.log(`Ex ${i} | done=${done} | attempts=${att}/3 | challenge=${ch}`);
  }

  // ==================== EX 1 ====================
  console.log("\n=== EX 1: Follow the gas ===");
  const burner = ethers.getAddress("0x" + challenges[0].slice(26));
  console.log("Burner address:", burner);
  const ex1In = await getTransfers({
    fromBlock: "0x0",
    toAddress: burner,
    category: ["external", "internal"],
  });
  for (const t of ex1In) {
    console.log(`  block ${parseInt(t.blockNum, 16)} | ${t.category} | from=${t.from} | value=${t.value} ETH | tx=${t.hash}`);
  }

  // ==================== EX 2 ====================
  console.log("\n=== EX 2: Amount fingerprint (NaiveMixer) ===");
  const r2 = await ethers.provider.getTransactionReceipt(challenges[1]);
  if (!r2) throw new Error("Receipt Ex 2 introuvable");
  let targetAmount = 0n;
  for (const log of r2.logs) {
    if (log.address.toLowerCase() === NAIVE_MIXER.toLowerCase()) {
      const parsed = naive.interface.parseLog(log);
      if (parsed?.name === "Withdrawal") {
        targetAmount = parsed.args.amount;
        console.log(`Payout block=${r2.blockNumber} | to=${parsed.args.to} | amount=${ethers.formatEther(targetAmount)} ETH (${targetAmount} wei)`);
      }
    }
  }
  const naiveIn = await getTransfers({
    toBlock: ethers.toQuantity(r2.blockNumber),
    toAddress: NAIVE_MIXER,
    category: ["external"],
  });
  console.log(`Deposits into NaiveMixer up to block ${r2.blockNumber}: ${naiveIn.length}`);
  for (const t of naiveIn) {
    const tx = await ethers.provider.getTransaction(t.hash);
    if (tx && tx.value === targetAmount) {
      console.log(`  [MATCH] block ${parseInt(t.blockNum, 16)} | depositor=${t.from} | value=${ethers.formatEther(tx.value)} ETH | tx=${t.hash}`);
    }
  }

  // ==================== EX 3 ====================
  console.log("\n=== EX 3: Timing correlation (FixedMixer timing) ===");
  const r3 = await ethers.provider.getTransactionReceipt(challenges[2]);
  if (!r3) throw new Error("Receipt Ex 3 introuvable");
  console.log(`Target payout block=${r3.blockNumber} | tx=${challenges[2]}`);
  const tDep = await getTransfers({
    toBlock: ethers.toQuantity(r3.blockNumber),
    toAddress: FIXED_TIMING,
    category: ["external"],
  });
  const tWith = await getTransfers({
    toBlock: ethers.toQuantity(r3.blockNumber),
    fromAddress: FIXED_TIMING,
    category: ["internal"],
  });
  const events = [
    ...tDep.map((t) => ({ block: parseInt(t.blockNum, 16), type: "DEPOSIT ", addr: t.from, hash: t.hash })),
    ...tWith.map((t) => ({ block: parseInt(t.blockNum, 16), type: "WITHDRAW", addr: t.to, hash: t.hash })),
  ].sort((a, b) => a.block - b.block || (a.type === "DEPOSIT " ? -1 : 1));
  let pending = 0;
  for (const e of events) {
    pending += e.type === "DEPOSIT " ? 1 : -1;
    const mark = e.hash.toLowerCase() === challenges[2].toLowerCase() ? " <--- CHALLENGE" : "";
    console.log(`  block ${e.block} | ${e.type} | ${e.addr} | pending=${pending} | tx=${e.hash}${mark}`);
  }

  // ==================== EX 4 ====================
  console.log("\n=== EX 4: Gas money (FixedMixer crowd) ===");
  const r4 = await ethers.provider.getTransactionReceipt(challenges[3]);
  if (!r4) throw new Error("Receipt Ex 4 introuvable");
  let ex4Recipient = "";
  for (const log of r4.logs) {
    if (log.address.toLowerCase() === FIXED_CROWD.toLowerCase()) {
      const parsed = crowd.interface.parseLog(log);
      if (parsed?.name === "Withdrawal") {
        ex4Recipient = parsed.args.to;
        console.log(`Payout block=${r4.blockNumber} | recipient=${ex4Recipient}`);
      }
    }
  }
  const ex4In = await getTransfers({
    fromBlock: "0x0",
    toAddress: ex4Recipient,
    category: ["external", "internal"],
  });
  const crowdDeps = await getTransfers({
    toBlock: ethers.toQuantity(r4.blockNumber),
    toAddress: FIXED_CROWD,
    category: ["external"],
  });
  const depositorSet = new Set(crowdDeps.map((t) => t.from.toLowerCase()));
  for (const t of ex4In) {
    const isDep = depositorSet.has(t.from.toLowerCase()) ? " [IS CROWD DEPOSITOR]" : "";
    console.log(`  block ${parseInt(t.blockNum, 16)} | ${t.category} | from=${t.from} | value=${t.value} ETH${isDep} | tx=${t.hash}`);
  }

  // ==================== EX 5 ====================
  console.log("\n=== EX 5: Clustering (FixedMixer crowd) ===");
  const r5 = await ethers.provider.getTransactionReceipt(challenges[4]);
  if (!r5) throw new Error("Receipt Ex 5 introuvable");
  const recipients: string[] = [];
  for (const log of r5.logs) {
    if (log.address.toLowerCase() === FIXED_CROWD.toLowerCase()) {
      const parsed = crowd.interface.parseLog(log);
      if (parsed?.name === "Withdrawal") {
        recipients.push(parsed.args.to);
      }
    }
  }
  console.log(`Batch payout block=${r5.blockNumber} | ${recipients.length} recipients:`);
  const destCount: Record<string, string[]> = {};
  for (const rec of recipients) {
    const outs = await getTransfers({
      fromBlock: ethers.toQuantity(r5.blockNumber),
      fromAddress: rec,
      category: ["external", "internal"],
    });
    console.log(`  Recipient ${rec}:`);
    for (const t of outs) {
      console.log(`    -> block ${parseInt(t.blockNum, 16)} | to=${t.to} | value=${t.value} ETH | tx=${t.hash}`);
      const key = t.to.toLowerCase();
      destCount[key] = destCount[key] ?? [];
      destCount[key].push(rec);
    }
  }
  console.log("\nDestinations reçues par plusieurs recipients :");
  for (const [dest, sources] of Object.entries(destCount)) {
    if (sources.length > 1) {
      console.log(`  [CLUSTER x${sources.length}] ${ethers.getAddress(dest)} <- ${sources.join(", ")}`);
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
