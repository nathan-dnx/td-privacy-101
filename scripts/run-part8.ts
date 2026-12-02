import fs from "fs";
import path from "path";
import { ethers } from "hardhat";
import { POSEIDON_T3 } from "./lib/deploy";
import { compileCircuit, Prover } from "./lib/noir";
import { createNote, merklePath, toBytes32, withdrawalInputs, Note } from "./lib/pool";

const TOKEN = "0x72f1d5fF02ff9445c0e32D5B7901631941a9C6F7";
const EVALUATOR = "0x24fe33097987977F5bDcD68C9643e1C4F3976563";
const POSEIDON_ADDR = "0xBEc715A40Edbc6E701D77790dC1a11d6E4Ac01Bd";
const VERIFIER_SRC = "contracts/Verifier.sol";
const NOTES_PATH = path.resolve(process.cwd(), "notes/part8-notes.json");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function appendEnv(key: string, value: string) {
  const envPath = path.resolve(process.cwd(), ".env");
  let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, "utf8") : "";
  if (content.length > 0 && !content.endsWith("\n")) content += "\n";
  content += `${key}=${value}\n`;
  fs.writeFileSync(envPath, content, "utf8");
  process.env[key] = value;
}

async function deployAndWait(factory: any, args: any[], label: string) {
  const contract = await factory.deploy(...args);
  const tx = contract.deploymentTransaction();
  console.log(`[TX] Deploy ${label} envoyé: ${tx?.hash}`);
  const receipt = await tx.wait(2);
  const addr = await contract.getAddress();
  console.log(`[OK] ${label} déployé à ${addr} (bloc ${receipt?.blockNumber}). Pause 12s (EIP-7702)...`);
  await sleep(12000);
  return { addr, blockNumber: receipt?.blockNumber ?? 0 };
}

async function sendAndWait(txPromise: Promise<any>, label: string) {
  const tx = await txPromise;
  console.log(`[TX] ${label} envoyé: ${tx.hash}`);
  const receipt = await tx.wait(2);
  console.log(`[OK] ${label} confirmé (bloc ${receipt?.blockNumber}, gas=${receipt?.gasUsed}). Pause 12s (EIP-7702)...`);
  await sleep(12000);
  return receipt;
}

function loadOrCreateNotes(): Note[] {
  fs.mkdirSync(path.dirname(NOTES_PATH), { recursive: true });
  if (fs.existsSync(NOTES_PATH)) {
    const raw = JSON.parse(fs.readFileSync(NOTES_PATH, "utf8"));
    return raw.map((n: any) => createNote(BigInt(n.nullifier), BigInt(n.secret)));
  }
  const notes = [createNote(), createNote(), createNote()];
  fs.writeFileSync(
    NOTES_PATH,
    JSON.stringify(
      notes.map((n) => ({
        nullifier: n.nullifier.toString(),
        secret: n.secret.toString(),
        commitment: toBytes32(n.commitment),
        nullifierHash: toBytes32(n.nullifierHash),
      })),
      null,
      2,
    ),
  );
  console.log(`3 notes générées et sauvegardées dans ${NOTES_PATH}`);
  return notes;
}

async function fetchLeavesChunked(pool: any, fromBlock: number): Promise<bigint[]> {
  const latest = await ethers.provider.getBlockNumber();
  const leaves: bigint[] = [];
  let chunk = 500;
  let cur = fromBlock;
  while (cur <= latest) {
    const end = Math.min(cur + chunk - 1, latest);
    try {
      const events = await pool.queryFilter(pool.filters.Deposit(), cur, end);
      for (const ev of events) {
        const { commitment, leafIndex } = (ev as any).args;
        leaves[Number(leafIndex)] = BigInt(commitment);
      }
      cur = end + 1;
    } catch (err) {
      if (chunk > 10) chunk = Math.max(10, Math.floor(chunk / 2));
      else throw err;
    }
  }
  return leaves;
}

async function main() {
  const [signer] = await ethers.getSigners();
  const student = await signer.getAddress();
  const evaluator = await ethers.getContractAt("EvaluatorPool", EVALUATOR, signer);
  const token = await ethers.getContractAt("TDERC20_PRIVACY", TOKEN, signer);

  const startBal = await ethers.provider.getBalance(student);
  console.log(`Student : ${student} | Solde ETH : ${ethers.formatEther(startBal)} ETH\n`);

  // ==================== DEPLOY VERIFIER + MINIPOOL ====================
  let poolAddr = await evaluator.studentPool(student);
  if (poolAddr === ethers.ZeroAddress) {
    poolAddr = process.env.MINIPOOL_ADDRESS || ethers.ZeroAddress;
  }

  if (poolAddr === ethers.ZeroAddress) {
    let verifierAddr = process.env.MINIPOOL_VERIFIER;
    if (!verifierAddr) {
      let relLib = process.env.MINIPOOL_RELATIONS_LIB;
      if (!relLib) {
        const res = await deployAndWait(
          await ethers.getContractFactory(`${VERIFIER_SRC}:RelationsLib`, signer),
          [],
          "RelationsLib",
        );
        relLib = res.addr;
        appendEnv("MINIPOOL_RELATIONS_LIB", relLib);
      }

      let zkLib = process.env.MINIPOOL_ZKTRANSCRIPT_LIB;
      if (!zkLib) {
        const res = await deployAndWait(
          await ethers.getContractFactory(`${VERIFIER_SRC}:ZKTranscriptLib`, signer),
          [],
          "ZKTranscriptLib",
        );
        zkLib = res.addr;
        appendEnv("MINIPOOL_ZKTRANSCRIPT_LIB", zkLib);
      }

      const verFactory = await ethers.getContractFactory(`${VERIFIER_SRC}:HonkVerifier`, {
        signer,
        libraries: {
          [`${VERIFIER_SRC}:RelationsLib`]: relLib,
          [`${VERIFIER_SRC}:ZKTranscriptLib`]: zkLib,
        },
      });
      const res = await deployAndWait(verFactory, [], "HonkVerifier");
      verifierAddr = res.addr;
      appendEnv("MINIPOOL_VERIFIER", verifierAddr);
    }

    const poolFactory = await ethers.getContractFactory("MiniPool", {
      signer,
      libraries: { [POSEIDON_T3]: POSEIDON_ADDR },
    });
    const res = await deployAndWait(poolFactory, [verifierAddr, EVALUATOR], "MiniPool");
    poolAddr = res.addr;
    appendEnv("MINIPOOL_ADDRESS", poolAddr);
    appendEnv("MINIPOOL_DEPLOY_BLOCK", String(res.blockNumber));
  } else {
    console.log(`MiniPool déjà déployé : ${poolAddr}`);
  }

  const pool = await ethers.getContractAt("MiniPool", poolAddr, signer);
  const deployBlock = Number(process.env.MINIPOOL_DEPLOY_BLOCK ?? "12258300");

  // ==================== STEP 2: REGISTER ====================
  if (!(await evaluator.exerciseProgression(student, 2))) {
    await sendAndWait(evaluator.submitPool(poolAddr), "Step 2: submitPool");
  } else {
    console.log("Step 2: déjà validé.");
  }

  const denom = await evaluator.DENOMINATION();
  const relayerFee = await evaluator.RELAYER_FEE();
  const recipient = await evaluator.recipientOf(student);
  const [note1, note2, note3] = loadOrCreateNotes();

  const leaves = await fetchLeavesChunked(pool, deployBlock);
  console.log(`Feuilles déjà déposées dans MiniPool : ${leaves.length}\n`);

  async function ensureDeposited(note: Note, label: string): Promise<number> {
    let idx = leaves.findIndex((c) => c === note.commitment);
    if (idx === -1) {
      await sendAndWait(
        evaluator.ex3_deposit(toBytes32(note.commitment), { value: denom }),
        `ex3_deposit (${label})`,
      );
      idx = leaves.length;
      leaves.push(note.commitment);
    } else {
      console.log(`${label} déjà déposée à l'index ${idx}.`);
    }
    return idx;
  }

  // ==================== STEP 3: DEPOSIT NOTE 1 ====================
  const idx1 = await ensureDeposited(note1, "Note 1");

  console.log("\nInitialisation du prover Noir (Barretenberg)...");
  const prover = await Prover.create(await compileCircuit("circuits/minipool"));

  // ==================== STEP 4: FULL WITHDRAWAL (NOTE 1) ====================
  if (!(await evaluator.exerciseProgression(student, 4))) {
    const path1 = merklePath(leaves.slice(0, idx1 + 1), idx1);
    console.log("Génération de la preuve ZK pour Step 4 (Note 1)...");
    const { proof: proof1 } = await prover.prove(
      withdrawalInputs(note1, path1, recipient, ethers.ZeroAddress, 0n),
    );
    await sendAndWait(
      evaluator.ex4_withdraw(proof1, toBytes32(path1.root), toBytes32(note1.nullifierHash)),
      "Step 4: ex4_withdraw",
    );
  } else {
    console.log("Step 4: déjà validé.");
  }

  // ==================== STEP 5: UNKNOWN ROOT (NOTE 2) ====================
  const idx2 = await ensureDeposited(note2, "Note 2");
  const path2 = merklePath(leaves.slice(0, idx2 + 1), idx2);
  let proof2: string | null = null;

  if (!(await evaluator.exerciseProgression(student, 5))) {
    console.log("Génération de la preuve ZK pour Step 5 & 6 (Note 2)...");
    const res2 = await prover.prove(
      withdrawalInputs(note2, path2, recipient, ethers.ZeroAddress, 0n),
    );
    proof2 = res2.proof;
    await sendAndWait(
      evaluator.ex5_unknownRoot(proof2, toBytes32(note2.nullifierHash)),
      "Step 5: ex5_unknownRoot",
    );
  } else {
    console.log("Step 5: déjà validé.");
  }

  // ==================== STEP 6: STALE ROOT (DEPOSIT NOTE 3, WITHDRAW NOTE 2) ====================
  const idx3 = await ensureDeposited(note3, "Note 3");
  if (!(await evaluator.exerciseProgression(student, 6))) {
    if (!proof2) {
      console.log("Génération de la preuve ZK pour Step 6 (Note 2)...");
      const res2 = await prover.prove(
        withdrawalInputs(note2, path2, recipient, ethers.ZeroAddress, 0n),
      );
      proof2 = res2.proof;
    }
    await sendAndWait(
      evaluator.ex6_staleRoot(proof2, toBytes32(path2.root), toBytes32(note2.nullifierHash)),
      "Step 6: ex6_staleRoot",
    );
  } else {
    console.log("Step 6: déjà validé.");
  }

  // ==================== STEP 7: RELAYER (NOTE 3) ====================
  if (!(await evaluator.exerciseProgression(student, 7))) {
    const path3 = merklePath(leaves.slice(0, idx3 + 1), idx3);
    console.log("Génération de la preuve ZK pour Step 7 (Note 3 avec relayer)...");
    const { proof: proof3 } = await prover.prove(
      withdrawalInputs(note3, path3, recipient, EVALUATOR, relayerFee),
    );
    await sendAndWait(
      evaluator.ex7_relay(proof3, toBytes32(path3.root), toBytes32(note3.nullifierHash)),
      "Step 7: ex7_relay",
    );
  } else {
    console.log("Step 7: déjà validé.");
  }

  await prover.destroy();

  const [balPts, dec, endEth] = await Promise.all([
    token.balanceOf(student),
    token.decimals(),
    ethers.provider.getBalance(student),
  ]);
  console.log(`\nSolde TD-PRIVACY-101 : ${ethers.formatUnits(balPts, dec)} points`);
  console.log(`Solde ETH restant    : ${ethers.formatEther(endEth)} ETH`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
