import { ethers } from "hardhat";
import { checkStealthAnnouncement } from "./my-stealth";

const SCHEME_ID = 1n;
const TOKEN = "0x72f1d5fF02ff9445c0e32D5B7901631941a9C6F7";
const EVALUATOR = "0xb89e758962D2d2847bA4Bf5ACF1538204b284e54";
const ANNOUNCER = "0x55649E01B5Df198D18D95b5cc5051630cfD45564";

async function queryLogsChunked(contract: any, filter: any, fromBlock: number, toBlock: number) {
  const logs: any[] = [];
  let chunk = 500;
  let cur = fromBlock;
  while (cur <= toBlock) {
    const end = Math.min(cur + chunk - 1, toBlock);
    try {
      const part = await contract.queryFilter(filter, cur, end);
      logs.push(...part);
      cur = end + 1;
    } catch (err: any) {
      if (chunk > 10) {
        chunk = Math.max(10, Math.floor(chunk / 2));
      } else {
        throw err;
      }
    }
  }
  return logs;
}

async function main() {
  const spendKey = process.env.STEALTH_SPENDING_KEY;
  const viewKey = process.env.STEALTH_VIEWING_KEY;
  const startBlock = Number(process.env.STEALTH_REQUEST_BLOCK ?? "12258300");
  if (!spendKey || !viewKey) throw new Error("Clés furtives manquantes dans .env");

  const [signer] = await ethers.getSigners();
  const student = await signer.getAddress();
  const evaluator = await ethers.getContractAt("EvaluatorStealth", EVALUATOR, signer);
  const announcer = await ethers.getContractAt("IERC5564Announcer", ANNOUNCER, signer);
  const token = await ethers.getContractAt("TDERC20_PRIVACY", TOKEN, signer);

  if (await evaluator.exerciseProgression(student, 2)) {
    console.log("Ex 2 déjà validé !");
    return;
  }

  const expectedHash: string = await evaluator.stealthAddressHash(student);
  if (expectedHash === ethers.ZeroHash) {
    console.log("Le bot n'a pas encore envoyé le paiement furtif (stealthAddressHash == 0). Réessaie plus tard.");
    return;
  }
  console.log(`Hash enregistré par le bot : ${expectedHash}`);

  const latest = await ethers.provider.getBlockNumber();
  console.log(`Scan des annonces ERC-5564 entre les blocs ${startBlock} et ${latest}...`);
  const filter = announcer.filters.Announcement(SCHEME_ID);
  const logs = await queryLogsChunked(announcer, filter, startBlock, latest);
  console.log(`${logs.length} annonce(s) trouvée(s).`);

  for (const log of logs) {
    const { stealthAddress, ephemeralPubKey, metadata } = log.args;
    const res = checkStealthAnnouncement(spendKey, viewKey, stealthAddress, ephemeralPubKey, metadata);
    if (res.match && res.stealthPrivateKey) {
      const hash = ethers.solidityPackedKeccak256(["address"], [stealthAddress]);
      if (hash.toLowerCase() !== expectedHash.toLowerCase()) continue;

      console.log(`[MATCH] Adresse furtive trouvée : ${stealthAddress}`);
      const stealthWallet = new ethers.Wallet(res.stealthPrivateKey);
      const message: string = await evaluator.claimMessage(student);
      const signature = await stealthWallet.signMessage(message);

      const tx = await evaluator.ex2_claim(signature);
      console.log(`[TX] ex2_claim envoyé : ${tx.hash}`);
      await tx.wait(2);
      console.log("[OK] Ex 2 validé (+3 points) !");

      const bal = await token.balanceOf(student);
      const dec = await token.decimals();
      console.log(`Nouveau solde TD-PRIVACY-101 : ${ethers.formatUnits(bal, dec)} points`);
      return;
    }
  }
  console.log("Aucune annonce correspondante trouvée dans cette plage de blocs.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
