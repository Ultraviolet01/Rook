# Crash-recovery test on Fly.io (11 December 2026)

Rook runs as one process on a Fly machine with restart policy `always`; its state (SQLite, memos, anchor key) is on the `/data` volume.
To check that a crash doesn't lose state or stop the agent, the running bot process was killed with `SIGKILL`, the way an
out-of-memory kill or a fatal error exit would end it.

| | Before (05:56:41 UTC) | After (05:59:09 UTC) |
|---|---|---|
| Bot process | PID 606 `cli.ts bot` | PID 605 `cli.ts bot` (new process) |
| Linked chats | 10 | 10 |
| Triage decisions stored | 26,366 | 26,475 (scout resumed) |
| Last scout decision | 05:56:27 | 05:59:02 |
| Research runs stored | 284 | 285 |
| Web app `GET /` | 200 | 200 |

Fly's machine events show the exit and the restart: `exit stopped 137` (SIGKILL), then `restart starting`, then `start started`.
The scout's next cycle ran within about two minutes of the kill, with nothing lost from the database.
`src/run-bot.ts` relies on this for errors the code doesn't handle: it logs them, closes SQLite and exits with status 1, and the platform restarts it.
