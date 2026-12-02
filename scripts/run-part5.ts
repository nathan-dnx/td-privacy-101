import fs from "fs";
import path from "path";
import { ethers } from "hardhat";
import {
  randomScalar,
  buildMetaAddress,
  deriveStealthPayment,
  checkStealthAnnouncement,
  privToCompressedPub,
} from "./my-stealth";

const SCHEME_ID = 1n;
const TOKEN = "0x72f1d5fF02ff9445c0e32D5B7901631941a9C6F7";
const EVALUATOR = "0xb89e758962D2d2847bA4Bf5ACF1538204b284e54";
const REGISTRY = "0x6538E6bf4B0eBd30A8Ea093027Ac2422ce5d6538";
const ANNOUNCER = "0x55649E01B5Df198D18D95b5cc5051630cfD45564";
const INSTRUCTOR_REGISTRANT = "0x88B3a71021EC789A6CAEBc95be0A277F2462fFC0";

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

async function selfTest() {
  const sp = randomScalar();
  const vw = randomScalar();
  const meta = buildMetaAddress(sp, vw);
  if (privToCompressedPub(sp).toLowerCase() !== ethers.SigningKey.computePublicKey(sp, true).toLowerCase()) {
    throw new Error("Self-test failed: compressed pubkey mismatch with ethers");
  }
  const payment = deriveStealthPayment(meta);
  const metadata = ethers.concat([payment.viewTag, "0x0000000000000000000000000000000000000001"]);
  const scan = checkStealthAnnouncement(sp, vw, payment.stealthAddress, payment.ephemeralPubKey, metadata);
  if (!scan.match || !scan.stealthPrivateKey) throw new Error("Self-test failed: scan did not match");
  const w = new ethers.Wallet(scan.stealthPrivateKey);
  if (w.address.toLowerCase() !== payment.stealthAddress.toLowerCase()) {
    throw new Error("Self-test failed: derived private key does not match stealth address");
  }
  console.log("[OK] Auto-test cryptographique ERC-5564 validé !\n");
}

async function main() {
  await selfTest();

  const [signer] = await ethers.getSigners();
  const student = await signer.getAddress();
  const evaluator = await ethers.getContractAt("EvaluatorStealth", EVALUATOR, signer);
  const registry = await ethers.getContractAt("IERC6538Registry", REGISTRY, signer);
  const announcer = await ethers.getContractAt("IERC5564Announcer", ANNOUNCER, signer);
  const token = await ethers.getContractAt("TDERC20_PRIVACY", TOKEN, signer);

  // 1. Clés furtives persistantes dans .env
  let spendKey = process.env.STEALTH_SPENDING_KEY;
  let viewKey = process.env.STEALTH_VIEWING_KEY;
  if (!spendKey || !viewKey) {
    spendKey = randomScalar();
    viewKey = randomScalar();
    appendEnv("STEALTH_SPENDING_KEY", spendKey);
    appendEnv("STEALTH_VIEWING_KEY", viewKey);
    console.log("Nouvelles clés furtives générées et sauvegardées dans .env.");
  } else {
    console.log("Clés furtives existantes chargées depuis .env.");
  }
  const myMeta = buildMetaAddress(spendKey, viewKey);
  console.log(`Student : ${student}`);
  console.log(`My meta : ${myMeta}\n`);

  // ==================== EX 1 ====================
  const ex1Done = await evaluator.exerciseProgression(student, 1);
  const onchainMeta: string = await registry.stealthMetaAddressOf(student, SCHEME_ID);
  if (onchainMeta.toLowerCase() !== myMeta.toLowerCase()) {
    await sendAndWait(registry.registerKeys(SCHEME_ID, myMeta), "ERC6538.registerKeys");
  } else {
    console.log("ERC6538: méta-adresse déjà enregistrée.");
  }
  if (!ex1Done) {
    await sendAndWait(evaluator.ex1_registered(), "EvaluatorStealth.ex1_registered");
  } else {
    console.log("Ex 1: déjà validé.");
  }

  // ==================== EX 2 (request) ====================
  const requested = await evaluator.paymentRequested(student);
  if (!requested) {
    const currentBlock = await ethers.provider.getBlockNumber();
    appendEnv("STEALTH_REQUEST_BLOCK", String(currentBlock));
    await sendAndWait(evaluator.ex2_requestPayment(), "EvaluatorStealth.ex2_requestPayment");
  } else {
    console.log("Ex 2: demande de paiement déjà envoyée au bot.");
  }

  // ==================== EX 3 (send + announce) ====================
  const ex3Done = await evaluator.exerciseProgression(student, 3);
  if (ex3Done) {
    console.log("Ex 3: déjà validé par le bot.");
  } else if (process.env.STEALTH_EX3_ANNOUNCED === "1") {
    console.log("Ex 3: paiement déjà envoyé et annoncé (en attente du passage du bot).");
  } else {
    const instructorMeta: string = await registry.stealthMetaAddressOf(INSTRUCTOR_REGISTRANT, SCHEME_ID);
    console.log(`\nInstructor meta-address: ${instructorMeta}`);
    if (ethers.getBytes(instructorMeta).length !== 66) {
      throw new Error("Méta-adresse de l'instructeur introuvable ou invalide sur ERC6538Registry");
    }
    const payment = deriveStealthPayment(instructorMeta);
    const metadata = ethers.concat([payment.viewTag, student]);
    console.log(`Ex 3 -> stealthAddress : ${payment.stealthAddress}`);
    console.log(`Ex 3 -> ephemeralPubKey: ${payment.ephemeralPubKey}`);
    console.log(`Ex 3 -> metadata (21B) : ${metadata}`);

    await sendAndWait(
      signer.sendTransaction({ to: payment.stealthAddress, value: ethers.parseEther("0.0001") }),
      "Ex 3 ETH transfer (0.0001 ETH)"
    );
    await sendAndWait(
      announcer.announce(SCHEME_ID, payment.stealthAddress, payment.ephemeralPubKey, metadata),
      "Ex 3 ERC5564.announce"
    );
    appendEnv("STEALTH_EX3_ANNOUNCED", "1");
    appendEnv("STEALTH_EX3_ADDR", payment.stealthAddress);
  }

  const balance = await token.balanceOf(student);
  const decimals = await token.decimals();
  console.log(`\nSolde TD-PRIVACY-101 : ${ethers.formatUnits(balance, decimals)} points`);
  const hashRecorded = await evaluator.stealthAddressHash(student);
  console.log(`Ex 2 stealthAddressHash enregistré par le bot : ${hashRecorded}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
