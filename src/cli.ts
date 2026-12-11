#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { investigate } from "./agent.js";
import { anchorHash, explorerUrl, loadKeypair, verifyAnchor } from "./anchor.js";
import { loadConfig } from "./config.js";
import { memoHash, saveMemo } from "./report.js";
import { runBot } from "./run-bot.js";
import { runScout } from "./scout.js";

const USAGE = `Rook: grounded due-diligence memos for Solana tokens

Usage:
  rook <mint address | ticker | name> [--anchor] [--out <dir>]
  rook verify <memo dir>
  rook keygen              create the devnet keypair used by --anchor
  rook scout [--once] [--research] [--interval <sec>]
                           watch CoinGecko for new launches and traction, triage, and
                           (with --research) research the selected tokens
  rook bot [--no-scout] [--interval <sec>]
                           run the Telegram bot (needs TELEGRAM_BOT_TOKEN); also runs the
                           scout and sends approved memos to subscribed chats

  anchor <dir>  anchor a memo already written (memo.md + evidence.json)
  --anchor   write the memo's SHA-256 to Solana (Memo program) and record the signature
  --out      output folder (default: memos/)
`;

async function main(argv: string[]) {
  const cfg = loadConfig();
  if (!argv.length || argv.includes("-h") || argv.includes("--help")) return void console.log(USAGE);

  if (argv[0] === "scout") {
    const iv = argv.indexOf("--interval");
    await runScout(cfg, {
      once: argv.includes("--once"),
      research: argv.includes("--research"),
      intervalSec: iv >= 0 ? Number(argv[iv + 1]) : 60,
    });
    return;
  }

  if (argv[0] === "bot") {
    const iv = argv.indexOf("--interval");
    await runBot(cfg, { scout: !argv.includes("--no-scout"), scoutIntervalSec: iv >= 0 ? Number(argv[iv + 1]) : 120, watchIntervalSec: 3600 });
    return;
  }

  if (argv[0] === "keygen") {
    if (existsSync(cfg.anchorKeypairPath)) throw new Error(`${cfg.anchorKeypairPath} already exists`);
    const kp = await Keypair.generate();
    writeFileSync(cfg.anchorKeypairPath, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
    console.log(`Wrote ${cfg.anchorKeypairPath}\nAddress: ${kp.publicKey.toBase58()}\nFund it on devnet: https://faucet.solana.com`);
    return;
  }

  if (argv[0] === "anchor") {
    // Anchor a memo that was already written: hash memo.md + evidence.json and record it with the Memo program.
    const dir = argv[1];
    if (!dir) throw new Error("rook anchor <memo dir>");
    const hash = memoHash(readFileSync(join(dir, "memo.md"), "utf8"), readFileSync(join(dir, "evidence.json"), "utf8"));
    const kp = await loadKeypair(cfg.anchorKeypairPath);
    const sig = await anchorHash(hash, cfg.anchorRpc, kp);
    writeFileSync(join(dir, "anchor.json"), JSON.stringify({ signature: sig, hash, rpc: cfg.anchorRpc, signer: kp.publicKey.toBase58() }, null, 2));
    console.log(`Anchored ${hash}: ${explorerUrl(sig, cfg.anchorRpc)}`);
    return;
  }

  if (argv[0] === "verify") {
    const dir = argv[1];
    if (!dir) throw new Error("rook verify <memo dir>");
    const report = readFileSync(join(dir, "memo.md"), "utf8");
    const evidence = readFileSync(join(dir, "evidence.json"), "utf8");
    const hash = memoHash(report, evidence);
    const anchorFile = join(dir, "anchor.json");
    if (!existsSync(anchorFile)) return void console.log(`hash ${hash}\nNo anchor.json: this memo was not anchored.`);
    const a = JSON.parse(readFileSync(anchorFile, "utf8")) as { signature: string; hash: string; rpc: string; signer?: string };
    const local = a.hash === hash;
    const ok = local && (await verifyAnchor(a.signature, hash, a.rpc, a.signer));
    console.log(
      ok ? `VERIFIED: memo matches the hash anchored in ${explorerUrl(a.signature, a.rpc)}`
      : !local ? `MISMATCH: memo or evidence changed since it was anchored (local ${hash}).`
      : `MISMATCH: the files match anchor.json, but the transaction doesn't prove it (not finalized, failed, no Memo instruction with this hash, or not signed by ${a.signer ?? "any key"}).`,
    );
    process.exitCode = ok ? 0 : 1;
    return;
  }

  const anchor = argv.includes("--anchor");
  const outIdx = argv.indexOf("--out");
  const outRoot = outIdx >= 0 ? argv[outIdx + 1] : "memos";
  const target = argv.filter((a, i) => !a.startsWith("--") && !(outIdx >= 0 && i === outIdx + 1)).join(" ").trim();
  if (!cfg.coingeckoKey) console.error("warning: COINGECKO_API_KEY is not set; requests may be rate-limited or refused.");

  console.error(`Investigating ${target} ...`);
  const result = await investigate(target, cfg, {
    onEvent: (e) => {
      if (e.type === "tool") console.error(`  ${e.ok ? "✓" : "✗"} ${e.name} ${JSON.stringify(e.input)}`);
      else console.error(`  ↻ grounding check flagged ${e.issues} figure(s); asking the agent to fix them`);
    },
  });

  const { dir, report, evidence } = saveMemo(target, result, outRoot);

  console.log(report);
  console.error(`Saved to ${dir}`);

  if (anchor) {
    const hash = memoHash(report, evidence);
    const kp = await loadKeypair(cfg.anchorKeypairPath);
    const sig = await anchorHash(hash, cfg.anchorRpc, kp);
    writeFileSync(join(dir, "anchor.json"), JSON.stringify({ signature: sig, hash, rpc: cfg.anchorRpc, signer: kp.publicKey.toBase58() }, null, 2));
    console.error(`Anchored on Solana: ${explorerUrl(sig, cfg.anchorRpc)}`);
  }
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`error: ${(err as Error).message}`);
  process.exitCode = 1;
});
