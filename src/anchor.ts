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
  const tx = await conn.getParsedTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  return anchorMatches(tx, hash, signer);
}

type ParsedTxLike = {
  meta?: { err?: unknown } | null;
  transaction?: { message?: { accountKeys?: { pubkey: { toString(): string } | string; signer?: boolean }[]; instructions?: { programId: { toString(): string } | string; parsed?: unknown }[] } };
} | null;

/** The pure part of verifyAnchor, for tests. */
export function anchorMatches(tx: ParsedTxLike, hash: string, signer?: string): boolean {
  if (!tx || !tx.meta || tx.meta.err !== null && tx.meta.err !== undefined) return false;
  const msg = tx.transaction?.message;
  const want = `rook:v1:${hash}`;
  const memo = (msg?.instructions ?? []).some((ix) => String(ix.programId) === MEMO_PROGRAM_ID.toBase58() && ix.parsed === want);
  if (!memo) return false;
  const signers = (msg?.accountKeys ?? []).filter((k) => k.signer).map((k) => String(typeof k.pubkey === "string" ? k.pubkey : k.pubkey.toString()));
  if (!signers.length) return false;
  return signer ? signers.includes(signer) : true;
}

export function explorerUrl(signature: string, rpcUrl: string): string {
  const cluster = rpcUrl.includes("devnet") ? "?cluster=devnet" : rpcUrl.includes("testnet") ? "?cluster=testnet" : "";
  return `https://explorer.solana.com/tx/${signature}${cluster}`;
}
