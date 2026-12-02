import { ethers } from "ethers";

const P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2Fn;
const N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141n;
const GX = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798n;
const GY = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8n;

export type Point = { x: bigint; y: bigint } | null;
const G: Point = { x: GX, y: GY };

function mod(a: bigint, m: bigint): bigint {
  const r = a % m;
  return r >= 0n ? r : r + m;
}

function modPow(base: bigint, exp: bigint, m: bigint): bigint {
  let result = 1n;
  let b = mod(base, m);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % m;
    b = (b * b) % m;
    e >>= 1n;
  }
  return result;
}

function modInv(a: bigint, m: bigint): bigint {
  let t = 0n, newT = 1n;
  let r = m, newR = mod(a, m);
  while (newR !== 0n) {
    const q = r / newR;
    [t, newT] = [newT, t - q * newT];
    [r, newR] = [newR, r - q * newR];
  }
  if (r > 1n) throw new Error("Not invertible");
  return mod(t, m);
}

export function pointAdd(a: Point, b: Point): Point {
  if (!a) return b;
  if (!b) return a;
  if (a.x === b.x) {
    if (mod(a.y + b.y, P) === 0n) return null;
    const lam = mod(3n * a.x * a.x * modInv(2n * a.y, P), P);
    const x3 = mod(lam * lam - 2n * a.x, P);
    const y3 = mod(lam * (a.x - x3) - a.y, P);
    return { x: x3, y: y3 };
  }
  const lam = mod((b.y - a.y) * modInv(b.x - a.x, P), P);
  const x3 = mod(lam * lam - a.x - b.x, P);
  const y3 = mod(lam * (a.x - x3) - a.y, P);
  return { x: x3, y: y3 };
}

export function pointMul(k: bigint, pt: Point): Point {
  let scalar = mod(k, N);
  let res: Point = null;
  let addend: Point = pt;
  while (scalar > 0n) {
    if (scalar & 1n) res = pointAdd(res, addend);
    addend = pointAdd(addend, addend);
    scalar >>= 1n;
  }
  return res;
}

function toHex32(v: bigint): string {
  return v.toString(16).padStart(64, "0");
}

export function compressPoint(pt: Point): string {
  if (!pt) throw new Error("Point at infinity");
  const prefix = (pt.y & 1n) === 0n ? "02" : "03";
  return "0x" + prefix + toHex32(pt.x);
}

export function decompressPoint(hex: string): Point {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length !== 66) throw new Error("Invalid compressed pubkey length");
  const prefix = clean.slice(0, 2);
  if (prefix !== "02" && prefix !== "03") throw new Error("Invalid compressed prefix");
  const x = BigInt("0x" + clean.slice(2));
  if (x >= P) throw new Error("x >= P");
  const y2 = mod(x * x * x + 7n, P);
  let y = modPow(y2, (P + 1n) / 4n, P);
  if (mod(y * y, P) !== y2) throw new Error("Point not on curve");
  const wantOdd = prefix === "03";
  if (((y & 1n) === 1n) !== wantOdd) y = P - y;
  return { x, y };
}

export function pointToAddress(pt: Point): string {
  if (!pt) throw new Error("Point at infinity");
  const uncompressed64 = "0x" + toHex32(pt.x) + toHex32(pt.y);
  const hash = ethers.keccak256(uncompressed64);
  return ethers.getAddress("0x" + hash.slice(26));
}

function hashSharedSecret(S: Point): { sScalar: bigint; viewTag: string } {
  if (!S) throw new Error("Invalid shared secret");
  const sHex = ethers.keccak256("0x" + toHex32(S.x) + toHex32(S.y));
  return {
    sScalar: mod(BigInt(sHex), N),
    viewTag: "0x" + sHex.slice(2, 4),
  };
}

export function randomScalar(): string {
  while (true) {
    const raw = BigInt(ethers.hexlify(ethers.randomBytes(32)));
    if (raw > 0n && raw < N) return "0x" + toHex32(raw);
  }
}

export function privToCompressedPub(privKey: string): string {
  return compressPoint(pointMul(BigInt(privKey), G));
}

export function buildMetaAddress(spendingPriv: string, viewingPriv: string): string {
  const kSpendPub = privToCompressedPub(spendingPriv);
  const kViewPub = privToCompressedPub(viewingPriv);
  return ethers.concat([kSpendPub, kViewPub]);
}

export function parseMetaAddress(metaHex: string): { spendingPub: Point; viewingPub: Point } {
  const bytes = ethers.getBytes(metaHex);
  if (bytes.length !== 66) throw new Error(`Expected 66-byte meta-address, got ${bytes.length}`);
  const spendingPub = decompressPoint(ethers.hexlify(bytes.slice(0, 33)));
  const viewingPub = decompressPoint(ethers.hexlify(bytes.slice(33, 66)));
  return { spendingPub, viewingPub };
}

export function deriveStealthPayment(metaHex: string) {
  const { spendingPub, viewingPub } = parseMetaAddress(metaHex);
  const ephemeralPriv = randomScalar();
  const r = BigInt(ephemeralPriv);
  const R = pointMul(r, G);
  const S = pointMul(r, viewingPub);
  const { sScalar, viewTag } = hashSharedSecret(S);
  const P_stealth = pointAdd(spendingPub, pointMul(sScalar, G));
  return {
    stealthAddress: pointToAddress(P_stealth),
    ephemeralPubKey: compressPoint(R),
    viewTag,
  };
}

export function checkStealthAnnouncement(
  spendingPriv: string,
  viewingPriv: string,
  announcedStealthAddr: string,
  ephemeralPubKey: string,
  metadata: string
): { match: boolean; stealthPrivateKey?: string } {
  try {
    const metaBytes = ethers.getBytes(metadata);
    if (metaBytes.length < 1) return { match: false };
    const R = decompressPoint(ephemeralPubKey);
    const S = pointMul(BigInt(viewingPriv), R);
    const { sScalar, viewTag } = hashSharedSecret(S);
    if (ethers.hexlify(metaBytes.slice(0, 1)).toLowerCase() !== viewTag.toLowerCase()) {
      return { match: false };
    }
    const K_spend = pointMul(BigInt(spendingPriv), G);
    const P_stealth = pointAdd(K_spend, pointMul(sScalar, G));
    const derivedAddr = pointToAddress(P_stealth);
    if (derivedAddr.toLowerCase() !== ethers.getAddress(announcedStealthAddr).toLowerCase()) {
      return { match: false };
    }
    const pPriv = mod(BigInt(spendingPriv) + sScalar, N);
    return { match: true, stealthPrivateKey: "0x" + toHex32(pPriv) };
  } catch {
    return { match: false };
  }
}
