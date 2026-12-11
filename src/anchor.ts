import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";

export const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

export async function loadKeypair(path: string): Promise<Keypair> {
  const secret = JSON.parse(readFileSync(path, "utf8")) as number[];
  return await Keypair.fromSecretKey(Uint8Array.from(secret));
}

/** Write "rook:v1:<sha256>" to Solana with the Memo program. Returns the transaction signature. */
export async function anchorHash(hash: string, rpcUrl: string, payer: Keypair): Promise<string> {
  const conn = new Connection(rpcUrl, "confirmed");
  const ix = new TransactionInstruction({
    programId: MEMO_PROGRAM_ID,
    keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: false }],
    data: Buffer.from(`rook:v1:${hash}`, "utf8"),
  });
  return sendAndConfirmTransaction(conn, new Transaction().add(ix), [payer]);
}

/**
 * Check that a confirmed, successful transaction contains a Memo program instruction whose data is exactly
 * "rook:v1:<hash>", and that it was signed (by `signer` when one is given). Log text alone isn't enough:
 * any program could print that string.
 */
export async function verifyAnchor(signature: string, hash: string, rpcUrl: string, signer?: string): Promise<boolean> {
  const conn = new Connection(rpcUrl, "confirmed");
  // Finalized: the proof is meant to be permanent, so a block that could still be dropped doesn't count.
  const tx = await conn.getParsedTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: "finalized" });
  return anchorMatches(tx, hash, signer);
}

type ParsedTxLike = {
  meta?: { err?: unknown } | null;
  transaction?: { message?: { accountKeys?: { pubkey: { toString(): string } | string; signer?: boolean }[]; instructions?: { programId: { toString(): string } | string; parsed?: unknown; data?: string }[] } };
} | null;

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Decode base58 (the encoding RPC uses for instruction data it didn't parse). */
export function base58Decode(s: string): Uint8Array | null {
  let n = 0n;
  for (const ch of s) {
    const v = B58.indexOf(ch);
    if (v < 0) return null;
    n = n * 58n + BigInt(v);
  }
  const bytes: number[] = [];
  while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of s) { if (ch !== "1") break; bytes.unshift(0); }
  return Uint8Array.from(bytes);
}

/** The memo text of an instruction: the RPC's parsed form, or its raw base58 data decoded as UTF-8. */
function memoText(ix: { parsed?: unknown; data?: string }): string | null {
  if (typeof ix.parsed === "string") return ix.parsed;
  if (typeof ix.data === "string") {
    const b = base58Decode(ix.data);
    return b ? new TextDecoder("utf-8", { fatal: false }).decode(b) : null;
  }
  return null;
}

/** The pure part of verifyAnchor, for tests. */
export function anchorMatches(tx: ParsedTxLike, hash: string, signer?: string): boolean {
  if (!tx || !tx.meta || tx.meta.err !== null && tx.meta.err !== undefined) return false;
  const msg = tx.transaction?.message;
  const want = `rook:v1:${hash}`;
  const memo = (msg?.instructions ?? []).some((ix) => String(ix.programId) === MEMO_PROGRAM_ID.toBase58() && memoText(ix) === want);
  if (!memo) return false;
  const signers = (msg?.accountKeys ?? []).filter((k) => k.signer).map((k) => String(typeof k.pubkey === "string" ? k.pubkey : k.pubkey.toString()));
  if (!signers.length) return false;
  return signer ? signers.includes(signer) : true;
}

export function explorerUrl(signature: string, rpcUrl: string): string {
  const cluster = rpcUrl.includes("devnet") ? "?cluster=devnet" : rpcUrl.includes("testnet") ? "?cluster=testnet" : "";
  return `https://explorer.solana.com/tx/${signature}${cluster}`;
}
