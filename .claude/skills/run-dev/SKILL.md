---
name: run-dev
description: Start prddd locally and test checkout presence or the hosted Cloudflare app in a browser.
---

# Running prddd locally

`pnpm dev` starts the checkout viewer, the presence server on port 4310, and
the hosted viewer with its local Cloudflare Worker. Open the address on the
hosted task's `open` line to test hosted routes, sign-in, and rooms. Email
sign-in links appear in the terminal. Use separate browser profiles to test
two signed-in users.

Run `pnpm dev:hosted` for the hosted stack on its own. Ctrl-C preserves this
worktree's hosted data. To wipe that data, stop the stack and run
`pnpm dev:hosted --reset`.

Open the checkout viewer in two windows to see two cursors. `?name=Ada` sets
a name, and `?kind=agent` shows the client as an agent. For a direct Vite
command, select `--mode demo`, `--mode serve`, or `--mode hosted`.
