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

/** Check that a transaction carries the Rook memo for this hash. */
export async function verifyAnchor(signature: string, hash: string, rpcUrl: string): Promise<boolean> {
  const conn = new Connection(rpcUrl, "confirmed");
  const tx = await conn.getTransaction(signature, { maxSupportedTransactionVersion: 0, commitment: "confirmed" });
  return Boolean(tx?.meta?.logMessages?.some((l) => l.includes(`rook:v1:${hash}`)));
}

export function explorerUrl(signature: string, rpcUrl: string): string {
  const cluster = rpcUrl.includes("devnet") ? "?cluster=devnet" : rpcUrl.includes("testnet") ? "?cluster=testnet" : "";
  return `https://explorer.solana.com/tx/${signature}${cluster}`;
}
