import fs from "fs";
import path from "path";
import { ethers } from "hardhat";
import { Group, Identity, generateProof } from "@semaphore-protocol/core";

const TOKEN = "0x72f1d5fF02ff9445c0e32D5B7901631941a9C6F7";
const EVALUATOR = "0xD099C23fbDCb8AA655dD03bC97B103Ea2A1dF96e";
const SEMAPHORE = "0xC10E5102A2Cc077BE3B9740Fc0Ad7e27Ff8E0245";
const BALLOT_ID = 42n;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendAndWait(txPromise: Promise<any>, label: string) {
  const tx = await txPromise;
  console.log(`[TX] ${label} envoyé: ${tx.hash}`);
  const receipt = await tx.wait(2);
  console.log(`[OK] ${label} confirmé (bloc ${receipt?.blockNumber}). Pause 12s (EIP-7702)...`);
  await sleep(12000);
  return receipt;
}

function appendEnv(key: string, value: string) {
  const envPath = path.resolve(process.cwd(), ".env");
  let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
  if (content.length > 0 && !content.endsWith("\n")) content += "\n";
  content += `${key}=${value}\n`;
  fs.writeFileSync(envPath, content, "utf8");
  process.env[key] = value;
}

function formatProof(p: any) {
  return {
    merkleTreeDepth: p.merkleTreeDepth,
    merkleTreeRoot: p.merkleTreeRoot,
    nullifier: p.nullifier,
    message: p.message,
    scope: p.scope,
    points: p.points,
  };
}

async function main() {
  const [signer] = await ethers.getSigners();
  const student = await signer.getAddress();
  const evaluator = await ethers.getContractAt("EvaluatorVoting", EVALUATOR, signer);
  const semaphore = await ethers.getContractAt("ISemaphoreGroups", SEMAPHORE, signer);
  const token = await ethers.getContractAt("TDERC20_PRIVACY", TOKEN, signer);

  // 0. Charger ou générer 3 identités persistantes dans .env
  const identities: Identity[] = [];
  for (let i = 1; i <= 3; i++) {
    const key = `SEMAPHORE_ID_${i}`;
    let exported = process.env[key];
    if (!exported) {
      const id = new Identity();
      exported = id.export();
      appendEnv(key, exported);
      identities.push(id);
    } else {
      identities.push(Identity.import(exported));
    }
  }
  console.log(`Student: ${student}`);
  console.log(`3 identités Semaphore prêtes.\n`);

  // ==================== EX 1: Deploy & register ====================
  let votingAddr = await evaluator.studentVoting(student);
  if (votingAddr === ethers.ZeroAddress) {
    votingAddr = process.env.VOTING_ADDRESS || ethers.ZeroAddress;
  }

  if (votingAddr === ethers.ZeroAddress) {
    const Voting = await ethers.getContractFactory("Voting", signer);
    const deployed = await Voting.deploy(SEMAPHORE, BALLOT_ID);
    const deployTx = deployed.deploymentTransaction();
    console.log(`[TX] Déploiement Voting envoyé: ${deployTx?.hash}`);
    await deployed.waitForDeployment();
    votingAddr = await deployed.getAddress();
    appendEnv("VOTING_ADDRESS", votingAddr);
    console.log(`[OK] Voting déployé à ${votingAddr}. Pause 12s (EIP-7702)...`);
    await sleep(12000);
  } else {
    console.log(`Voting déjà déployé : ${votingAddr}`);
  }

  const voting = await ethers.getContractAt("Voting", votingAddr, signer);
  const groupId = await voting.groupId();
  const ballotId = await voting.ballotId();
  console.log(`groupId=${groupId} | ballotId=${ballotId}\n`);

  if (!(await evaluator.exerciseProgression(student, 1))) {
    await sendAndWait(evaluator.submitVoting(votingAddr), "Ex 1: submitVoting");
  } else {
    console.log("Ex 1: déjà validé.");
  }

  // ==================== EX 2: Build electorate (>= 3 members) ====================
  let currentSize = Number(await semaphore.getMerkleTreeSize(groupId));
  for (let i = currentSize; i < identities.length; i++) {
    await sendAndWait(voting.join(identities[i].commitment), `join() membre ${i + 1}/3`);
  }
  if (!(await evaluator.exerciseProgression(student, 2))) {
    await sendAndWait(evaluator.ex2_members(), "Ex 2: ex2_members");
  } else {
    console.log("Ex 2: déjà validé.");
  }

  // Reconstruire le groupe off-chain exactement dans le même ordre
  const group = new Group(identities.map((id) => id.commitment));
  const onchainRoot = await semaphore.getMerkleTreeRoot(groupId);
  if (BigInt(onchainRoot) !== group.root) {
    throw new Error(`Merkle root mismatch! on-chain=${onchainRoot} vs off-chain=${group.root}`);
  }
  console.log(`[OK] Merkle root vérifié : ${group.root}\n`);

  // ==================== EX 3: Cast anonymous vote ====================
  if (!(await evaluator.exerciseProgression(student, 3))) {
    console.log("Génération de la preuve ZK pour Ex 3 (option=1)...");
    const proof3 = await generateProof(identities[0], group, 1n, ballotId);
    await sendAndWait(evaluator.ex3_vote(formatProof(proof3)), "Ex 3: ex3_vote");
  } else {
    console.log("Ex 3: déjà validé.");
  }

  // ==================== EX 4: No double voting ====================
  if (!(await evaluator.exerciseProgression(student, 4))) {
    console.log("Génération de la preuve ZK pour Ex 4 (même identité, option=0)...");
    const proof4 = await generateProof(identities[0], group, 0n, ballotId);
    await sendAndWait(evaluator.ex4_doubleVote(formatProof(proof4)), "Ex 4: ex4_doubleVote");
  } else {
    console.log("Ex 4: déjà validé.");
  }

  // ==================== EX 5: Wrong scope ====================
  if (!(await evaluator.exerciseProgression(student, 5))) {
    console.log("Génération de la preuve ZK pour Ex 5 (autre identité, mauvais scope)...");
    const proof5 = await generateProof(identities[1], group, 1n, ballotId + 1n);
    await sendAndWait(evaluator.ex5_wrongScope(formatProof(proof5)), "Ex 5: ex5_wrongScope");
  } else {
    console.log("Ex 5: déjà validé.");
  }

  const balance = await token.balanceOf(student);
  const decimals = await token.decimals();
  console.log(`\nSolde TD-PRIVACY-101 : ${ethers.formatUnits(balance, decimals)} points`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
