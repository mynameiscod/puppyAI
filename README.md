# Puppy Ads AI

One dashboard for every ad account a business runs. Version 0.1 connects Meta Ads and Google Ads, read-only. An owner can also turn on ad creation for Meta, which creates approved ads paused, and lets the owner edit, pause and restart Meta campaigns, ad sets and ads. ChatGPT Ads connects with an API key, and the owner can turn on creating, editing, pausing and restarting for it too.

## Run it

You need Node 24 and Docker Desktop.

```
npm install
npm run setup      # creates .env with fresh secrets
npm run services   # MongoDB on 27018, Redis on 6380
npm run dev        # open http://localhost:5180
```

If the browser says "connection refused", the app is not running. Run `npm run dev` and keep that terminal open.

Anyone can create an account at `/signup`. Each one gets a separate workspace and is its owner. Use "Look around with sample data" to see the dashboard before adding keys. To connect real accounts, follow [docs/CONNECT-ACCOUNTS.md](docs/CONNECT-ACCOUNTS.md).

Confirmation and password emails are printed in the terminal until you set up an email service: see [docs/EMAIL.md](docs/EMAIL.md).

| Command | What it does |
|---|---|
| `npm test` | Server tests, with an in-memory MongoDB and no calls to Meta or Google |
| `npm run typecheck` | TypeScript across server and client |
| `npm run build` | Builds both. With `NODE_ENV=production`, the server also serves the client |

To put Puppy on a live website, follow [docs/GO-LIVE.md](docs/GO-LIVE.md).

## How it is put together

- `client/`: React 18, React Router 7, Vite, Bootstrap 5, Recharts
- `server/`: Express 4, Mongoose 9, BullMQ 6. The sync worker runs inside the API process
- `shared/`: the network directory and the types both sides use

To add a network, implement `AdProvider` in `server/src/providers/`, add its ID to `LIVE_NETWORKS`, and set its status to `live` in `shared/src/networks.ts`. The compiler then lists the other places that need it.

## Rules this code keeps

- Providers only read; publishing is a separate, owner-approved connector (`server/src/providers/meta-publish.ts`).
- Everything Puppy creates at an ad network is created paused, and only after the owner approves it.
- Only `server/src/providers/meta-control.ts` can start or stop spending, one named campaign, ad set or ad at a time, after the owner confirms.
- Every query is limited to one tenant.
- Access tokens are encrypted with AES-256-GCM and are never sent to the browser or written to logs.
- Currencies are never added together, and neither are results from different networks.
- Missing data shows as "n/a", not as zero.
- Sample data is labelled, and is deleted when a real account is connected.
