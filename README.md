# Rook

**A Solana research agent that won't alert you until every number checks out.**

Rook watches CoinGecko for new Solana launches and long-tail tokens gaining traction. It decides on its own which ones deserve a closer look, researches them with Claude, and writes a short memo where every figure cites its source. Code checks each figure against that source before anything is sent. Only memos that pass reach your Telegram. Each one's fingerprint is then written to Solana, and the alert says "fingerprint recorded on Solana" only when that transaction actually succeeded.

Built for the CoinGecko API × Superteam **Long Tail** hackathon, AI Agents track.

## For judges: try it in 2 minutes

| | |
|---|---|
| **Web app** | https://userook.vercel.app |
| **Telegram bot** | [@rookins_bot](https://t.me/rookins_bot) |
| **Code** | this repo, `main` branch |

1. **Web app.** Open https://userook.vercel.app and tap **Start watching**. Tap **Connect wallet** and pick yours from the list (Phantom, Solflare, Backpack, Coinbase, Trust, OKX, Glow, or any Wallet Standard wallet); you only sign a message, never a transaction. Rook asks before it reads your wallet, then shows:
   - **Portfolio**: your holdings with value, 24h change and **unrealized profit**. Rook works out cost basis from your own on-chain buys.
   - **Token page**: tap a holding for its chart, your position and Rook's research. If the token has no memo yet, press **Research this token**.
   - **Alerts**: approved memos for the verdicts you chose.
   - **Activity**: what the scout saw, what it dropped and why, and what it researched.
   - **Settings**: verdict filters, opt-in holdings watching and **Connect Telegram**.
2. **Telegram.** In Settings, tap **Connect Telegram**. It opens [@rookins_bot](https://t.me/rookins_bot) already linked to your account, and the bot lists its commands. Send `/check <CA>` with any Solana token's contract address. Rook replies with its research steps, then a memo card with the verdict, the checks that passed, a **Sources** button and a link to the full memo. The bot only works for chats linked from the website; opened directly, it points you to the site.
3. **Proof.** Open any memo's **/proof** page. It recomputes the memo's SHA-256 and checks it against the Solana devnet transaction that recorded it.

The deployed agent runs on Claude Haiku 5.5. The scout checks CoinGecko every 2 minutes and researches at most 6 tokens an hour, so alerts are deliberately rare. The **Activity** tab shows that it is working between alerts.

## Verify the live deployment yourself

Each step below checks something you can see on screen. Nothing on this list depends on taking our word for it.

- [ ] **Same release as GitHub.** Open `https://userook.vercel.app/version`. The `commit` it shows should match the latest commit on [`main`](https://github.com/Ultraviolet01/Rook/commits/main).
- [ ] **Wallet connection.** Open the web app, connect a Solana wallet (Phantom or Solflare) and sign the sign-in message. Signing is free: it is not a transaction.
- [ ] **Portfolio loading.** The portfolio page lists your SPL tokens with their USD values. Gains are shown only where the on-chain history is complete; see [Wallet PnL limitations](#wallet-pnl-limitations).
- [ ] **Token research.** Paste a mint address and press **Research**. A memo appears with its checks (authorities, liquidity, holders) and a verdict.
- [ ] **Activity history.** The activity page lists your research runs and alerts, newest first.
- [ ] **Telegram linking.** In the web app's Settings, tap **Connect Telegram**. [@rookins_bot](https://t.me/rookins_bot) opens already linked to your account and lists its commands.
- [ ] **Telegram research.** Send `/check <CA>`. The bot replies with its research steps, then a memo card that links to the same memo the web app shows.
- [ ] **Approved alert delivery.** Alerts arrive only for tokens that passed every check, so none may arrive during a short test. Each alert links to its memo.
- [ ] **Memo proof verification.** On a memo page, follow the Solana transaction link. The explorer shows a Memo-program instruction whose text is `rook:v1:<sha256 of the memo>`, signed by `7zuWY2U4tuPRdNgYm9YEcEd9tA4gDVdrRYhhU4LXvQJk`. You can re-check this offline with `rook anchor <memo-dir>`.

## Screenshots

| | |
|---|---|
| ![Portfolio: real holdings, value and profit traced from on-chain swaps](docs/screenshots/portfolio.png) | ![Token page: the agent's decision and Rook's research on a token you hold](docs/screenshots/token-research.png) |
| **Portfolio.** Balances from Solana, prices from CoinGecko, cost traced from the wallet's own swaps. | **Token page.** Why the agent approved, dropped or held the token, and its research. |
| ![Memo: verdict, safety checks, every figure cited](docs/screenshots/memo.png) | ![Proof: the memo's fingerprint checked against Solana devnet](docs/screenshots/proof.png) |
| **Memo.** Verdict and checks; every figure links to the evidence it came from. | **Proof.** The memo's SHA-256 recomputed and found in a finalized Solana devnet transaction. |

All four are from the running app on real data (a public trader's wallet and memos Rook wrote on 10–11 December 2026).

## Built during the hackathon

Everything in this repository was written for Long Tail during the hackathon window; it is not an existing project. The public commit history runs from 9 December 2026, and CI (`.github/workflows/ci.yml`) runs the typecheck and tests on every push. Built in that window:

- The research agent, its CoinGecko and Solana tools, the evidence ledger and the grounding check.
- The scout: new-launch, trending and rising-pool feeds, rule-based triage and the research budget.
- The verdict gate and repair pass, and Solana devnet anchoring with `rook verify`.
- The Telegram bot (alerts, `/check`, watchlist, holdings watch, quiet hours) and the website-first linking.
- The web app: Sign in with Solana and wallet picker, portfolio with traced cost basis, token pages, alerts, agent activity, memo and proof pages.
- Deployment on Fly.io with Vercel in front.

## What makes it different

- **No invented numbers.** Every tool result goes into an evidence ledger, and the memo must cite it (`[E3]`). A grounding check parses each figure and compares it with the cited evidence. If anything fails, the agent gets one repair pass; if it still fails, the memo is held back and never broadcast.
- **The agent picks its own work.** Fixed triage rules, with no AI involved, drop thin, wash-traded and stale tokens before any model call. That keeps cost per memo low and the alerts meaningful.
- **Verdicts are gated by code, not vibes.** A live mint or freeze authority, a risky Token-2022 extension or a check that could not run all block the two positive verdicts, whatever the model says.
- **Two sources for the facts that matter.** Mint and freeze authority come from CoinGecko *and* are read directly from Solana, and the memo says whether the two agree.
- **On-chain receipts.** Approved memos are hashed and written to Solana devnet through the Memo program, so anyone can prove a call wasn't edited after the price moved.
- **Read-only and opt-in.** Rook never asks for a transaction or holds funds. Wallet scanning and holdings alerts only happen after the user says yes.

```
$ npm start -- JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN
Investigating JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN ...
  ✓ onchain_token {"address":"JUPy..."}
  ✓ onchain_token_info {"address":"JUPy..."}
  ✓ solana_mint_account {"address":"JUPy..."}
  ...
```

## How the grounding works

Agents that talk about tokens make numbers up. Rook is built so that it can't do that quietly:

1. **Evidence ledger.** Every tool result gets an id (E1, E2, ...) and its exact source URL or RPC call.
2. **Citations required.** The agent must end every line that states a figure with the ids it used.
3. **Derived numbers are tools too.** Ratios and percentages go through a `calculate` tool. The model names each input by its evidence field (`E5.pools[0].reserve_usd`) and Rook reads the value itself; a formula may not contain any other number except unit constants (1, 24, 60, 100, 1000, 365). The result and its resolved inputs go into the ledger.

   When the memo uses a calculated figure, the grounding check proves the calculation *is* the metric claimed. `src/formula.ts` parses the formula, which may use only numbers, operand names, + − × ÷ and brackets. It reduces the formula to a ratio of polynomials with exact rational coefficients and compares it with the metric's definition: equivalent exactly, not sampled.
   - **Defined metrics:** liquidity ÷ market cap or ÷ volume, price, market-cap and volume changes, summed holder shares, developer share, buy/sell split, supply share, transfer fee from basis points, dollar sums and price × supply. A general "A as % of B" ratio is accepted only when A and B are the fields the label names, in that order.
   - **Order of readings:** each change needs two readings in a known order. ATH, high, open and "24h ago" fields count as the earlier value. OHLCV rows are newest first, and CoinGecko history is oldest first.
   - **Matching kinds:** a history cell only backs its own column, so a volume cell is never a price. A "%" figure can only be backed directly by a field that holds a percentage.
   - **Fail closed:** a calculation for a metric without a definition is rejected.
   - **Same domain:** a formula must divide by exactly the factors the definition divides by, so `1` is not accepted for `a / a`. Operands common to every term are pulled out (`a*b + a*c` is `a` and `b + c`), but this isn't full polynomial factorisation. A formula like `d / (a*a − b*b)` won't match `d / ((a − b)(a + b))` and is rejected: a false negative, never a false accept. The 34 real production memos checked contain none of these.
4. **Grounding check.** Rook parses every figure in the memo (`$1.23B`, `41.3%`, `48.2M`) and checks it against the numbers in the evidence it cites, allowing only the rounding its display precision implies. A dollar figure labelled as price, liquidity, volume, market cap or FDV must match a field of that kind (`reserve_usd` for liquidity, `volume_usd` for volume, and so on), not just any number in the record. If anything fails, the agent gets one repair pass with the exact failing lines. Any figure still unverified is printed at the bottom of the memo.
5. **Verdict gate.** The memo must end in one of four labels: *Strong early signals*, *Worth watching*, *Interesting but wait* or *High risk*. Code enforces hard rules from the fetched evidence: authorities must be verified on Solana; a live mint or freeze authority can never be rated *Strong early signals* or *Worth watching*; *Strong early signals* needs at least $50,000 of verified liquidity. A memo is approved only if it is grounded and passes every rule (`src/verdict.ts`).
6. **On-chain receipt (optional).** `--anchor` writes `rook:v1:<sha256 of memo + evidence>` to Solana with the Memo program. `rook verify <dir>` recomputes the hash and checks that the transaction succeeded, holds a Memo program instruction with exactly that text, and was signed by the anchoring key, at finalized commitment. It reads the parsed memo or decodes the raw instruction data. A test checks a real Rook devnet transaction, and `scripts/e2e-proof.sh` runs the whole cycle: anchor, verify, tamper with the memo, the evidence or the signer, then verify again. `docs/e2e-proof.log` is a run against production on 11 December 2026.

## How the CoinGecko API is used

CoinGecko is Rook's main data source. Its tools are:

| Tool | Endpoint | Used for |
|---|---|---|
| `coingecko_search` | `/search` | Resolve a ticker or name to a coin id |
| `coingecko_coin` | `/coins/{id}` | Price, market cap, FDV, volume, ATH, supply, Solana mint |
| `coingecko_price_history` | `/coins/{id}/market_chart` | Price and volume trend |
| `onchain_token` | `/onchain/networks/solana/tokens/{address}` | On-chain price, FDV, reserves for any token, listed or not |
| `onchain_token_info` | `/onchain/networks/solana/tokens/{address}/info` | Mint/freeze authority, GT score, holder stats, socials |
| `onchain_token_pools` | `/onchain/networks/solana/tokens/{address}/pools` | Pools by liquidity and volume, pool age |
| `onchain_top_holders` | `/onchain/networks/solana/tokens/{address}/top_holders` | Holder concentration (Analyst plan) |
| `onchain_pool_ohlcv` | `/onchain/networks/solana/pools/{pool}/ohlcv/day` | 30-day candles for the main pool |
| `onchain_pool_trades` | `/onchain/networks/solana/pools/{pool}/trades` | Recent buy/sell pressure |
| `technical_signals` | `/onchain/networks/solana/pools/{pool}/ohlcv/{day,hour}` | Trend, volatility, drawdown, volume trend, computed in code (`src/signals.ts`) |
| `find_categories` | `/coins/categories/list` | Find the token's narrative category |
| `category_comparables` | `/coins/categories` + `/coins/markets?category=` | Category momentum and the top 10 peers to compare against |

The API key is sent as a header, so it never appears in the cited source URLs or in saved evidence. Every memo ends with "Price and market data provided by CoinGecko".

## How Solana is used

- **Wallet sign-in.** Sign In With Solana: the user signs a plain-text message and the server checks the Ed25519 signature. No transaction is ever requested.
- **Balances and profit.** Holdings come from `getBalance` and `getTokenAccountsByOwner`. Cost basis comes from the wallet's own swaps (`getSignaturesForAddress` and `getTransaction`, from pre- and post-token balances). SOL, WSOL and USDC/USDT payments are valued at the time of the trade, and token-for-token swaps at the pool's hourly candle from CoinGecko. Profit is unrealized, average-cost.
- **RPC failover.** `SOLANA_RPC_URL` takes several endpoints. Rook moves past one that is rate-limited or down, and memos cite the provider's address, never its key.
- **Independent on-chain checks.** `solana_mint_account` reads the mint account over Solana JSON-RPC (`getAccountInfo`) for mint authority, freeze authority, supply, decimals, token program and Token-2022 extensions. The agent compares these with CoinGecko's security fields and says whether they agree. `solana_holder_breakdown` measures holder concentration among wallets only. It reads every token account of the mint (`getProgramAccounts` filtered by mint), adds up balances per owner, and checks that they add up to the supply. It then classifies owners from the largest down: Pump.fun bonding curves, PumpSwap pools, Raydium AMM v4, CPMM and CLMM, Orca Whirlpools and Meteora DAMM v2 and DLMM pools are left out of wallet concentration and reported separately as the token balance they hold (not as locked or withdrawable liquidity; pool liquidity in dollars is the separate liquidity check). AMM v4, CPMM and DAMM v2 are recognised by their vault-authority addresses. For PumpSwap, CLMM, Whirlpools and DLMM the owner must be the program's pool account (checked by its account discriminator) and the token account must be one of the two vaults recorded in it; anything else those programs own, such as reward vaults, stays unclassified. Wallets are owners on the ed25519 curve; program addresses and accounts of unrecognised programs stay unclassified and are never counted as wallets or pools. The check passes only when the full holder list was read and the top 10 would stay within the threshold even if every unclassified owner were a wallet; it is high concentration if the identified wallets alone exceed it; otherwise it's unknown. Many RPC endpoints refuse `getProgramAccounts` for the token programs. Then Rook uses Solana's 20 largest token accounts instead and marks the result as an estimate: a wallet holding through several smaller accounts can be missed, so it can show high concentration but never passes. Exchange wallets can't be told apart from other wallets. If the breakdown can't run, CoinGecko's top holders or `solana_largest_accounts` are used, pools included. They are samples too, and pools aren't separated in them, so holder concentration read from them is always unknown.
- **Memo receipts.** With `--anchor`, the memo's hash is signed and written to Solana via the Memo program (devnet by default). `rook verify` checks it against the chain.

## Setup

Requires Node 22.13+ (Rook uses the built-in `node:sqlite`).

```bash
git clone https://github.com/Ultraviolet01/Rook && cd Rook
npm install
cp .env.example .env    # add your CoinGecko key
ant auth login          # or set ANTHROPIC_API_KEY in .env
```

Get a CoinGecko key from the hackathon's free Analyst access form, or a free Demo key (set `COINGECKO_PLAN=demo`; `onchain_top_holders` needs a paid plan, and Rook falls back to Solana RPC without it).

## Usage

```bash
npm start -- <mint | ticker | name>              # write a memo
npm start -- BONK                                # by ticker
npm start -- <mint> --anchor                     # also anchor its hash on Solana devnet
npm start -- verify memos/<folder>               # check a memo against its anchor
npm start -- keygen                              # create the devnet keypair for --anchor
```

Each run saves `memo.md` and `evidence.json` (plus `anchor.json` when anchored) under `memos/`.

To anchor, run `keygen`, fund the printed address at https://faucet.solana.com (devnet), then add `--anchor`.

## Scout mode

Rook can also watch CoinGecko for new Solana launches and older tokens gaining traction, and decide on its own which ones deserve a full research pass.

```bash
npm start -- scout --once              # one cycle: fetch, triage, print decisions
npm start -- scout --once --research   # ...and research the selected tokens
npm start -- scout --research          # keep running, one cycle every 60s (inside `rook bot`, every 2 minutes)
```

Each cycle:

1. **Watch.** Pulls `/onchain/networks/solana/new_pools` and `/onchain/networks/solana/trending_pools` (1h), and `/onchain/pools/megafilter` for older Solana pools (72h+, $15k+ liquidity, $20k+ 24h volume) sorted by 1h price gain, so an older token waking up is seen before it trends.
2. **Triage (plain rules, no AI).** New launches need at least 30 minutes of age, $15k liquidity, 40 trades and 15 buyers in the last hour. A pool with no buyer count is not researched, because the buyer and wash-trading checks can't run on it. Older tokens also need real traction: on CoinGecko trending, or last hour's volume at least 3x the 24h hourly average, with $20k+ hourly volume. A token researched in the last 24h is skipped, and at most 6 tokens are researched per hour, highest score first; one of those slots goes to the best older token found by the rising-pools feed, if any passes. The thresholds are in `src/triage.ts`.
3. **Safety pre-screen (no AI).** Before spending a Claude call, Rook checks the conditions its verdict gate uses to refuse a positive verdict (`alertBlockers` in `src/verdict.ts`, the same function the gate calls). It reads them with plain CoinGecko and Solana RPC calls: live mint, freeze or transfer-fee authority, risky Token-2022 extensions and liquidity. Missing holder data doesn't block it (see Checks count). If any blocks it, no memo could become an alert, so the token isn't researched automatically. It shows in Activity as "Not researched by AI" with the reasons, and anyone can still press Research to run it on demand. When to check again depends on why:
   - a confirmed problem waits 6 hours;
   - a check that couldn't be verified is retried after 30 minutes;
   - a check that didn't run because a data source was down is retried after 10 minutes.

   The bot's scout and `rook scout --research` share these safeguards (`autoResearchGuards` in `src/scout.ts`).
4. **Research.** Tokens that pass go through the same grounded research agent, told why the scout flagged them.

If the Claude API can't serve requests (out of credit, rejected key, rate limit, overload), Rook pauses AI research instead of failing on every token: 30 minutes for credit or key problems, 2 minutes for rate limits and overload. Then it tries again on its own. Errors the code doesn't handle are treated as bugs: Rook logs them, closes the database and exits, and the platform restarts it from its saved state (tested by killing the live process: `docs/recovery-test.md`). During the pause, scouting, triage, safety checks, drain alerts, wallet analytics, the web app and the bot keep running. An outage is never recorded as a failed run: on the Activity tab each token keeps its real result (Dropped, Too new), a token that clears triage and every safety check is still alerted, as "Worth watching", to the chats that get that verdict, with "AI memo pending" on the Telegram card and on the Activity tab. Only "Strong early signals" needs the AI's judgement. Those alerts stay as sent: when Claude answers again, Rook carries on with new tokens and doesn't go back to write their memos. A token that couldn't be alerted (its safety-check evidence wasn't kept) shows as "Awaiting AI" and is researched once Claude is back. Anyone who asks for a memo is told AI research is temporarily unavailable; the cause goes only to the server log (`src/ai-guard.ts`).

Every sighting, triage decision (with its reasons) and research run is kept in SQLite at `data/rook.db` (set `ROOK_DB` to move it).

## Telegram bot

```bash
# put TELEGRAM_BOT_TOKEN in .env first (from @BotFather)
npm start -- bot               # bot + scout: approved memos are sent to subscribed chats
npm start -- bot --no-scout    # bot only: /check, /watch, /settings
```

The bot is unlocked from the website: Settings → **Connect Telegram** opens it with a one-time link (`/start w_<token>`, 10 minutes) that moves the web account (wallet, settings, watchlist) onto that chat. A chat that wasn't linked this way gets a pointer to the site for every command, and no alerts. `/start` lists every command with what it does, and the same list fills Telegram's `/` menu. Commands: `/check <CA>`, `/watch <CA>`, `/unwatch <CA>`, `/watchlist`, `/settings`, `/quiet <start> <end>` (UTC) or `/quiet off`, `/portfolio`, `/unlink` (disconnect the chat), `/help`.

- **Only gated memos are sent.** A memo the gate rejects is never broadcast; `/check` shows "memo held back" with the reasons instead.
- **Checks count.** Every card shows e.g. "4 of 5 checks passed · 1 warning": mint authority revoked, freeze authority revoked, no live Token-2022 transfer-fee authority (someone who can change the fee on every transfer), liquidity of at least $15k (summed pool reserves), and top 10 holders holding at most 25% (a risk heuristic, set with `ROOK_MAX_TOP10_PCT`; top holders can be pools or exchanges). A live mint, freeze or transfer-fee authority blocks "Strong early signals" and "Worth watching". A check that could not run is **unknown, never safe**, and blocks "Strong early signals" and "Worth watching". The one exception is holder concentration: when it's unknown, a token can still be "Worth watching", and the card says "Holder concentration: Unknown", the reason, "Confidence: Limited" and "Strong signal verification: Not established". When the top 10 wallets, with pools and bonding curves left out, are above the threshold it's flagged as high concentration, which rules out "Strong early signals". Holder concentration only passes when Rook read every token account of the mint; an estimate from the largest accounts is unknown.
- **No evidence ids in chat.** Ids can't be tapped in Telegram, so cards say "✓ Every figure matches its source" and a **Sources** button lists them.
- **Alerts.** By default: Strong early signals and Worth watching for new tokens, and High risk for tokens you watch. At most 6 alerts an hour per chat, optional quiet hours, per-token mute.
- **Liquidity drain.** Watched tokens are re-checked hourly; a fall of 30% or more since the last check sends an alert. Missing data is not reported as a drain.
- **Links out.** DexScreener, Birdeye and Solscan on every card; Swap on Jupiter is never shown for High risk.

The bot uses long polling, so it needs no public server.

## Wallet connect and web pages

Set `ROOK_WEB_URL` (and `PORT`) and `rook bot` also serves a small web app:

- **`/connect`: Sign in with Solana.** `/connect` in Telegram sends a one-time link that expires after 10 minutes. The link carries a random token, never the chat id. The page finds Phantom, Solflare or Backpack and asks the wallet to **sign a plain-text message** (Sign-In-With-Solana layout: domain, address, statement, nonce, issued and expiry times). The server checks the Ed25519 signature against the exact message it issued, then links the wallet to the chat. Nonces and links are single-use. No transaction is ever requested; Rook only reads public balances. `/unlink` removes the wallet.
- **Holdings.** With a wallet linked, alerts and `/check` cards show "You hold N (x% of supply)", read with `getTokenAccountsByOwner`. A High risk verdict on a token you hold is sent even if you never watched it.
- **`/memo/<id>`** renders the saved memo with its sources table; evidence ids link to their rows.
- **`/proof/<id>`** recomputes the memo's SHA-256 and checks the anchoring transaction on Solana. The headline states the result of that check: unchanged, mismatch, chain unreachable, or not anchored.

**Wallet analytics.** For a linked wallet, `/portfolio` in Telegram and the web overview show:

- total value and 24h change (from each token's own 24h price change), SOL included;
- every priced holding with value, share of portfolio, 24h change and Rook's latest approved verdict;
- concentration (largest holding, top 3) and risk exposure: the share in tokens rated High risk and the share Rook hasn't researched;
- tokens CoinGecko has no price for (often spam or dust) are counted, never valued. Balances come from Solana (`getBalance`, `getTokenAccountsByOwner` for both token programs); prices from CoinGecko's batch `onchain/simple/.../token_price` (30 tokens per call, up to 600 per wallet). Results are cached for a minute.

**Overview.** Signing in with the wallet also opens a 30-day web session (an HttpOnly cookie; only its SHA-256 is stored). `GET /api/overview` returns everything a home screen needs as JSON: wallet analytics, watchlist, recent alerts, recent memos (held-back ones marked), the scout's last 24 hours (tokens seen, passed triage, researched, approved, held back) and alert settings. `/overview` renders it in a placeholder layout; `POST /api/logout` ends the session.

**Anchoring every alert.** When the anchor keypair exists (`rook keygen`, then fund it on devnet), every approved memo is anchored before it is sent, and its card says "fingerprint recorded on Solana". If anchoring fails the memo is still sent, without that line.

**Watch my holdings (opt-in, off by default).** In /settings a user can turn on holdings watching. Only then, and only with a wallet they linked by signing, Rook keeps their top 10 tokens (worth $10+, stablecoins skipped) on their watchlist: hourly liquidity-drain alerts and High risk alerts. Turning it off or /unlink removes those watches; manual watches are kept.

**Web app onboarding.** "Start watching" and "Open app" open `/overview`. Without a session the app is blurred behind a "Connect your Solana wallet" step (Sign in with Solana: one signed message, no transaction). After signing in, a second step asks before Rook reads anything: *Continue* starts the scan (balances from Solana, prices from CoinGecko, Rook's verdicts) with a progress animation; *Skip* goes straight to the overview, with a "Scan my wallet" button for later. Telegram is optional and lives in Settings: "Connect Telegram" opens the bot with a one-time link (`/start w_<token>`, 10 minutes), and the web account (wallet, scan choice, watchlist) moves onto that chat so alerts arrive there. Until then the account gets no Telegram messages.

## Deeper checks (no extra services)

Besides the five gate checks, the agent can dig further with data Rook already has:

- **Deployer profile**: the launcher wallet CoinGecko records, its share of supply, pump.fun graduation, and from Solana RPC its age, activity and SOL balance.
- **LP lock**: share of the top pool's liquidity that is locked or burned (`locked_liquidity_percentage`).
- **Trade clustering**: from the last 300 trades: unique wallets, top wallets' share of buy volume, and blocks with 3+ buyers (a bundle sign).
- **Risky Token-2022 extensions**: permanent delegate, transfer hook, non-transferable, frozen-by-default, pausable. Any of these blocks "Strong early signals" and "Worth watching".
- **Socials and community**: listed website/X/Telegram, and for listed coins CoinGecko's follower and watchlist counts.

Rook does not read X itself (that needs a paid API); memos say so under Data gaps.

## Deploy on Fly.io

Rook runs as one always-on machine: the scout, the Telegram bot and the web app. The code lives in `/app`, and everything Rook writes lives on a volume at `/data`: the SQLite database, saved memos and the devnet anchor key.

```sh
fly launch --no-deploy --copy-config --name <your-app-name>   # uses fly.toml and the Dockerfile
fly volumes create rook_data --size 1 --region iad            # same region as primary_region in fly.toml
fly secrets set TELEGRAM_BOT_TOKEN=... ANTHROPIC_API_KEY=... COINGECKO_API_KEY=... \
  SOLANA_RPC_URL=<url1>,<url2> ROOK_WEB_URL=https://<your-app-name>.fly.dev ROOK_BOT_URL=https://t.me/<your_bot>
fly deploy
```

`SOLANA_RPC_URL` takes several endpoints, comma-separated, in order of preference (e.g. Helius, then a second provider). Rook moves to the next one when an endpoint is rate-limited or down, and the public mainnet endpoint is always the last fallback. Memos cite only the provider's address, never the key in the URL.

To record memos on Solana devnet, create the anchor key on the volume once and fund it with devnet SOL (free, from faucet.solana.com):

```sh
fly ssh console -C "sh -c 'cd /data && node --import /app/node_modules/tsx/dist/esm/index.mjs /app/src/cli.ts keygen'"
fly apps restart <your-app-name>
```

The live demo puts a Vercel project in front of Fly (`vercel.json` with one rewrite to the Fly app) so the site has a cleaner address; `ROOK_WEB_URL` is set to that address because the wallet sign-in message names it.

Logs: `fly logs`. The machine never sleeps (`auto_stop_machines = "off"`), because the scout and bot run in the background.

## Tests

```bash
npm test        # grounding check, tools (mocked HTTP/RPC), agent loop (scripted model)
npm run typecheck
```

## Architecture

```mermaid
flowchart LR
  subgraph Sources
    CG[CoinGecko API<br/>new pools, trending, OHLCV]
    RPC[Solana RPC / Helius<br/>mint, holders, wallets]
  end
  CG --> T[Triage]
  T --> P[Pre-screen<br/>no AI: authorities, liquidity, holders]
  P -- possible alert --> G{AI guard<br/>circuit breaker}
  P -- otherwise --> W[Waits for a user<br/>to press Research]
  W --> G
  G --> A[Claude research loop]
  A <-->|tools| CG
  A <-->|tools| RPC
  A <-->|tools| C[calculate<br/>restricted formula parser]
  A --> L[Evidence ledger]
  L --> V[Grounding + verdict gate]
  V --> M[Memo]
  M --> S[(SQLite store)]
  M --> AN[Solana Memo program<br/>rook:v1:sha256 anchor]
  V -- passed every check --> TG[Telegram bot alerts]
  S --> WEB[Web app]
  subgraph Hosting
    VC[Vercel proxy<br/>userook.vercel.app] --> FLY[Fly.io machine<br/>bot + web + scout]
  end
  WEB -.served by.- FLY
```

## Liquidity methodology

- **What the figure is.** Liquidity is the sum of `reserve_in_usd` over the token's pools that CoinGecko returns. Each value covers both sides of a pool.
- **It may be incomplete.** CoinGecko returns a limited page of pools and does not index every DEX. The real figure can be higher than Rook's, but it is not counted as higher.
- **Unknown blocks good verdicts.** If no pool data comes back, liquidity is recorded as *unknown* rather than zero. Unknown is a blocker, so the token cannot get a positive verdict or an alert.
- **Fallback.** The token-level `total_reserve_in_usd` is used only when there is no pool data. It counts only the token's own side, roughly half a pool's value, so it understates liquidity.
- **Ratios.** Liquidity ratios, such as liquidity to market cap, name their denominator. The grounding check rejects any claim whose denominator differs from the calculation behind it.

## Wallet PnL limitations

Rook rebuilds cost basis from on-chain history. That history is often incomplete, so an estimate is never presented as a final figure.

- **Missing transactions.** RPC history is fetched up to a limit. Older trades outside that window are missing.
- **Transfers.** Tokens received by transfer, airdrop or from a CEX have no purchase price, so their cost is *unknown*.
- **Incomplete swaps.** Multi-hop, aggregator or failed swaps may not parse into a clean in/out pair. Those legs are skipped and the token is marked *history incomplete*.
- **Historical prices.** A swap paid in a token other than SOL or USDC needs that token's price at the time. If CoinGecko has no price for that moment, the cost stays unknown.
- **Token-to-token swaps.** These are valued through the historical USD price of the token paid. This is an approximation.
- **How the app shows it.** A per-token gain appears only when that token's history is complete. Otherwise it shows "history incomplete" or "cost unknown". The portfolio total is labelled an estimate and says what share of holdings it covers.

## Design notes

- Model: Claude Haiku 5.5 by default, with adaptive thinking, in a self-hosted tool loop (`src/agent.ts`) so judges can run it locally from this README. Set `ROOK_MODEL` to use another model (Sonnet and Opus also get server-side refusal fallback).
- Tool inputs are validated with Zod before any request; Solana addresses must be base58.
- API errors come back to the agent as tool errors, so it records a data gap and carries on instead of guessing.
- `calculate` reads its inputs from named evidence fields and refuses any typed-in number other than unit constants.

## Layout

```
src/agent.ts       agent loop, system prompt, repair pass
src/tools.ts       tool definitions and the evidence-recording runner
src/grounding.ts   figure extraction and the grounding check
src/coingecko.ts   CoinGecko client
src/solana.ts      Solana RPC reads
src/anchor.ts      Memo-program anchoring and verification
src/report.ts      memo rendering, sources table, hash
src/verdict.ts     verdict gate and the checks list
src/bot.ts         Telegram bot: commands, memo cards, alerts, drain checks
src/telegram.ts    minimal Telegram Bot API client
src/run-bot.ts     runs the bot with the scout, watchlist checks, anchoring and web app
src/web.ts         web app: wallet sign-in, overview, memo and proof pages
src/wallet.ts      wallet analytics (value, 24h change, concentration, risk exposure)
src/overview.ts    overview data for /api/overview
src/siws.ts        Sign in with Solana message and Ed25519 signature check
src/markdown.ts    safe Markdown rendering for memo pages
src/scout.ts       watch → triage → research cycle
src/triage.ts      rule-based triage (no AI)
src/feeds.ts       CoinGecko new, trending and rising pool feeds
src/pnl.ts         cost basis and unrealized profit from on-chain buys
src/market.ts      token page market data and charts
src/app-ui.ts      web app screens: portfolio, token, alerts, activity, settings
src/store.ts       SQLite: chats, sightings, decisions, runs, watchlist, sessions
src/cli.ts         command line
```

Built for the Long Tail hackathon. Not financial advice.

## License

MIT
