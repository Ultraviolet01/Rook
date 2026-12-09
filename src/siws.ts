import { createPublicKey, randomBytes, verify } from "node:crypto";
import { PublicKey } from "@solana/web3.js";

/**
 * Sign in with Solana: the wallet signs a plain-text message (never a transaction).
 * The message follows the Sign-In-With-Solana text layout so wallets show it clearly.
 */
export interface SignInFields {
  domain: string;
  address: string;
  statement: string;
  nonce: string;
  issuedAt: string;
  expirationTime: string;
}

export const SIGN_IN_TTL_MS = 10 * 60_000;

export function newNonce(): string {
  return randomBytes(16).toString("hex");
}

export function signInMessage(f: SignInFields): string {
  return [
    `${f.domain} wants you to sign in with your Solana account:`,
    f.address,
    "",
    f.statement,
    "",
    `Nonce: ${f.nonce}`,
    `Issued At: ${f.issuedAt}`,
    `Expiration Time: ${f.expirationTime}`,
  ].join("\n");
}

export function isSolanaAddress(a: string): boolean {
  try {
    return new PublicKey(a).toBase58() === a;
  } catch {
    return false;
  }
}

// DER prefix for an Ed25519 SubjectPublicKeyInfo; the 32-byte key follows it.
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** True when `signature` (64 bytes) is address's Ed25519 signature over the exact message bytes. */
export function verifySignature(message: string, signature: Uint8Array, address: string): boolean {
  if (signature.length !== 64 || !isSolanaAddress(address)) return false;
  const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(new PublicKey(address).toBytes())]), format: "der", type: "spki" });
  return verify(null, Buffer.from(message, "utf8"), key, Buffer.from(signature));
}
