import { ethers } from "hardhat";
import { POSEIDON_T3, deployHonkVerifier, deployPoseidonT3 } from "./lib/deploy";
import { compileCircuit, Prover } from "./lib/noir";
import { createNote, merklePath, toBytes32, withdrawalInputs } from "./lib/pool";

async function main() {
  const [student] = await ethers.getSigners();
  const td = await (await ethers.getContractFactory("TDERC20_PRIVACY")).deploy("TD-Privacy-101", "TD-PRIVACY-101", 0);
  await td.waitForDeployment();
  const poseidon = await deployPoseidonT3();
  const evaluator = await (
    await ethers.getContractFactory("EvaluatorPool", { libraries: { [POSEIDON_T3]: poseidon.target } })
  ).deploy(td.target);
  await evaluator.waitForDeployment();
  await (await td.setTeacher(evaluator.target, true)).wait();

  const verifier = await deployHonkVerifier("contracts/Verifier.sol");
  const pool = await (
    await ethers.getContractFactory("MiniPool", { libraries: { [POSEIDON_T3]: poseidon.target } })
  ).deploy(verifier.target, evaluator.target);
  await pool.waitForDeployment();

  const denom = await evaluator.DENOMINATION();
  const relayerFee = await evaluator.RELAYER_FEE();
  const recipient = await evaluator.recipientOf(student.address);

  // Step 2
  await (await evaluator.submitPool(pool.target)).wait();
  console.log("[LOCAL OK] Step 2: submitPool");

  // Step 3 (Note 1)
  const leaves: bigint[] = [];
  const note1 = createNote();
  await (await evaluator.ex3_deposit(toBytes32(note1.commitment), { value: denom })).wait();
  leaves.push(note1.commitment);
  console.log("[LOCAL OK] Step 3: ex3_deposit");

  const prover = await Prover.create(await compileCircuit("circuits/minipool"));

  // Step 4 (Withdraw Note 1)
  const path1 = merklePath(leaves, 0);
  const { proof: proof1 } = await prover.prove(withdrawalInputs(note1, path1, recipient, ethers.ZeroAddress, 0n));
  await (await evaluator.ex4_withdraw(proof1, toBytes32(path1.root), toBytes32(note1.nullifierHash))).wait();
  console.log("[LOCAL OK] Step 4: ex4_withdraw");

  // Step 5 (Deposit Note 2, prove against current root, test unknownRoot)
  const note2 = createNote();
  await (await evaluator.ex3_deposit(toBytes32(note2.commitment), { value: denom })).wait();
  leaves.push(note2.commitment);
  const path2 = merklePath(leaves, 1);
  const { proof: proof2 } = await prover.prove(withdrawalInputs(note2, path2, recipient, ethers.ZeroAddress, 0n));
  await (await evaluator.ex5_unknownRoot(proof2, toBytes32(note2.nullifierHash))).wait();
  console.log("[LOCAL OK] Step 5: ex5_unknownRoot");

  // Step 6 (Deposit Note 3 so root changes, then withdraw Note 2 with stale root)
  const note3 = createNote();
  await (await evaluator.ex3_deposit(toBytes32(note3.commitment), { value: denom })).wait();
  leaves.push(note3.commitment);
  await (await evaluator.ex6_staleRoot(proof2, toBytes32(path2.root), toBytes32(note2.nullifierHash))).wait();
  console.log("[LOCAL OK] Step 6: ex6_staleRoot");

  // Step 7 (Withdraw Note 3 via Evaluator as relayer)
  const path3 = merklePath(leaves, 2);
  const { proof: proof3 } = await prover.prove(withdrawalInputs(note3, path3, recipient, await evaluator.getAddress(), relayerFee));
  await (await evaluator.ex7_relay(proof3, toBytes32(path3.root), toBytes32(note3.nullifierHash))).wait();
  console.log("[LOCAL OK] Step 7: ex7_relay");

  await prover.destroy();
  const bal = await td.balanceOf(student.address);
  console.log(`\nScore local Partie 8 : ${bal.toString()} / 12 points`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
