<p align="left">
	<picture>
		<source media="(prefers-color-scheme: dark)" srcset="./packages/brand/logo/web/lockup-tagline-dark.png">
		<img alt="Anthers" src="./packages/brand/logo/web/lockup-tagline-light.png" width="600">
	</picture>
</p>

Anthers is a nonprofit creative garden for everyone: a place for videos, games, music, writing, crafts, services, and more, all on an open-source, ad-free platform. A harmonious ecosystem where we can all nurture a creative internet worth loving again.

Here, your relationship with the creators and content you love belongs to you. Not to advertisers, data brokers, or billionaire edgelords. This is the place where we open the gates, and let you and the artists and artisans who inspire you be free.

No ads, ever. No shareholders, ever. Just freedom to see and be seen, to listen and be heard, and to understand and be understood.

`Anthers, Inc.` is a Colorado nonprofit corporation. There are no investors and no profit-taking: it cannot be acquired, and it cannot take corrupting investment. Our commitment to earnestly and unequivocally serving the interests of creators and their audiences is not just a promise, it's a structural commitment that can never be unwound.

This repository is the whole platform: the API, the web app, the creator Studio, and the shared packages underneath them. The desktop app lives in [anthers-desktop](https://github.com/anthers-inc/anthers-desktop). It is licensed [Apache-2.0](./LICENSE.md), with the exceptions listed in [`NOTICE`](./NOTICE).

## Status

**Open.** [anthers.org](https://anthers.org) is live and public — anyone can sign up, with a proof-of-work challenge standing in front of the signup form as abuse protection rather than any admission requirement. It is run by one person right now; the things one person must keep safe are what that challenge is for.

**The source is public; contributions are closed for the moment.** That is a temporary posture, not a philosophy. The model, the schema and the product surface are all still moving fast enough that an outside pull request would be an unkind thing to accept — we would be asking someone to build against a foundation we are still pouring. This repository is public because an open-source platform that handles other people's money and other people's work should be readable by the people it affects, and because building in the open is on the roadmap as a goal in its own right. When the platform reaches general availability and the ground stops shifting, this section is where the invitation will go.

In the meantime:

- **Security vulnerabilities are always welcome** and always in scope — see [`SECURITY.md`](./SECURITY.md).
- **Reading, forking and learning from the code** is exactly what the license is for.
- **Questions** are welcome at [contact@anthers.org](mailto:contact@anthers.org).

## How the Money Works

One primitive: a **monthly amount**, in dollars. What varies is who you give it to and what you get back.

**Support a creator** and it goes to that creator. Anthers keeps nothing from it — the only deductions are at-cost payment processing: its share of card processing and, where Stripe Tax calculates sales tax, its share of Stripe's 0.5% tax-calculation fee, both paid to Stripe. Supporting a creator also clears their **Badges**: levels they set themselves, at any amount they choose, each branded with a **Badge** they design.

**Support Anthers** and it backs the commons. Half of it goes to creators in two channels: the **Time Pool**, which pays in proportion to the time people spend with their work — a minute is a minute whether it was spent playing, watching, reading or listening — and a **Sticker budget** you hand out yourself, whose unspent remainder joins the pool. The rest covers your storage allowance at cost and this side's share of the payment-processing fees, and what remains — **Anthers Support** — funds free access and Anthers' charitable programs. Your **Anthers Badge simply is the amount you currently give Anthers**: Root, Sprout, Petal, Blossom, and a "+" beyond. There is no plan to pick.

**Public Access** is every streaming Work a creator chose not to gate — free to everyone, with nothing to clear. It is defined by the absence of a gate rather than by anything Anthers curates. A free account watches Public Access up to a monthly limit, free forever, with no trial and no expiry; supporting Anthers at the Public Access price removes the limit, and nothing above it buys any more access. What more buys is more reaching the creators you spend time with, in both channels.

**Downloads are free and unlimited**, on any number of devices, forever — a purchased Work re-downloads at no cost to anyone. Creators pay for their own storage beyond a free allowance, and that is the only creator-side charge.

**Where what you give Anthers goes.** Every row conserves exactly — the two creator lines, the storage reserved at that rung's allowance, the at-cost payment-processing line, and Anthers Support equal what you paid. The Time Pool and the Sticker budget are two channels into the same creator half: what a giver does not hand out as Stickers is paid to creators by time at the end of the cycle, so a month with no Stickers sends creators the same money. Storage is reserved at the rung's full allowance at the vendor's rate, and the unused reserve pours into Anthers Support — which makes that column a floor rather than a forecast.

| Badge | You pay | Time Pool → creators | Stickers → creators | Storage reserved | Payments\* | Anthers Support |
|:--|--:|--:|--:|--:|--:|--:|
| **Root** | $3.00 | $1.00 | $0.50 | $0.81 | $0.41 | **$0.28** |
| **Sprout** | $6.00 | $2.00 | $1.00 | $1.61 | $0.50 | **$0.89** |
| **Petal** | $9.00 | $3.00 | $1.50 | $2.42 | $0.61 | **$1.47** |
| **Blossom** | $12.00 | $4.00 | $2.00 | $3.22 | $0.71 | **$2.07** |

\* Payment processing, at cost: card processing at 2.9% + $0.30, plus Stripe Tax's 0.5% tax-calculation fee where it calculates tax, both paid to Stripe and charged once per transaction. The flat part does not scale with the amount, which is why Anthers Support grows faster than linearly. **No row depends on how much anyone watches** — delivery costs $0 at any volume, so these are exact figures rather than a scenario.

Every account watches **10 hours of Public Access a month, free forever** — no trial, no expiry. **$3 a month to Anthers removes the limit**, and nothing above it buys any more access.

**What a creator takes home.** Anthers keeps **$0.00** from every row; the only deductions are at-cost payment processing: Stripe's card fee and, where Stripe Tax calculates sales tax, its 0.5% tax-calculation fee.

| Sale | Creator receives | Card processing | Tax service |
|:--|--:|--:|--:|
| $10.00 digital | **$9.36** | $0.59 | $0.05 |
| $20.00 digital | **$19.02** | $0.88 | $0.10 |
| $25.00 physical | **$23.84** | $1.03 | $0.13 |

A directed $3.00 a month is the same shape: $3.00 gross, $0.39 card processing and at worst $0.02 tax service, **$2.59** to the creator — that being the worst case, since batching several destinations onto one monthly charge pays every creator on it more. Download size does not appear because it changes nothing: every download of a purchased work is included, forever, on any number of devices. Storage past your Badge's allowance is the only creator-side charge — the first 25 GiB free for a catalog and cloud saves alike, each rung bundling more, and past it the object-store rate with no mark-up. A Work anybody has saved is kept by the preservation program at Anthers' own cost, so it is never part of an allowance.

Sales tax is the only thing ever added on top of a displayed price. The full model, with its reasoning, is at [anthers.org/faq](https://anthers.org/faq).

## What's in Here

A Bun workspace monorepo. Four packages, three apps, one deployment. (The desktop app lives in [anthers-desktop](https://github.com/anthers-inc/anthers-desktop) — it consumes this app's *build*, not its packages.)

| Directory | What it is |
|---|---|
| `apps/api` | The hub: a Hono HTTP API on Bun, plus a separate background worker process. Owns auth, content, payments, access resolution, moderation, and every scheduled job. |
| `apps/web` | The React SPA — the public site, the reader/viewer/player surfaces, and the creator side at `/creator`. |
| `apps/admin` | The admin app at `admin.anthers.org`: the legal and moderation queues, job health and admin accounts, signed into with a separate admin account by emailed code. |
| `packages/db` | The whole schema as code, one Drizzle file per domain — auth, content, payments, subscriptions, integrations, moderation — plus the versioned migrations and the runner that applies them. |
| `packages/shared` | The model itself: exact money math, the Time Pool eligibility policy, the Public Access meter, and the shared constants every dial lives in. |
| `packages/web-shared` | The authoring stack shared by the web app and the desktop shell — including the one place an API origin is ever resolved. |
| `packages/brand` | The brand assets that ship — the official logo and its web-sized cuts, plus recolor-ready icon markup generated from Noun Project icons, with both the source SVGs and the generated markup committed. |

Beyond those: `content/` is local dev object storage, `scripts/` holds the repo's own tooling, `.do/app.yaml` is the deployment spec, and the `Makefile` is the front door to nearly everything.

## What the Platform Does

**Publishing.** A creator keeps a **Catalog** of **Works** — video, audio, comics and ebooks, games, software, images and prose. A Work carries its own visibility, its own dates (uploaded, released, and the creator's own claim about when it was *made*, at whatever precision they know it), its own access gates, its own comments and reviews, and its own earnings. Uploads are transcoded server-side: HLS ladders for video, loudness-normalized audio with precomputed waveforms, page-rasterized comics. A Work can be released, gated, discussed and paid for without a post ever existing.

**Posts and Projects.** A **Post** is an announcement that references Works — rich text with inline images, math and markdown. A **Project** groups Works and Posts around one subject. Neither confers access to anything; a Work always addresses itself.

**Reading, watching, playing.** Three players — video, audio, and a comic/ebook reader — on one shared transport that survives navigation, so a queued album keeps playing while you browse. A **Library** holds everything a person has kept: what they bought, permanently, plus anything free they chose to save. Follows produce a chronological feed that interleaves posts and releases, so releasing never costs a creator their reach. Reviews carry a score *and* text, because a number on its own says nothing worth moderating.

**Money.** Stripe Connect onboarding and payouts, direct purchases at an all-in list price, itemized monthly support subscriptions, per-item refunds that reconcile identically whether the buyer or the Stripe dashboard starts them, monthly cycle settlement, and daily Time Pool distribution across the creators each person actually spent time with.

**Operations.** A separate admin app, with its own accounts and sign-in, for activity and job-queue telemetry, the legal queues (data-rights requests, quarantine, public abuse reports, DMCA notices and legal holds) and a moderation queue with the reporting taxonomy behind it, plus account export and deletion, analytics for creators, cross-publishing, and an itch.io importer. The application watches itself: a deepened `/health` answers per component (database, job queue), unhandled errors are tracked in its own database — fingerprinted, deduplicated, and alerting the operator on first sight — the deployment spec carries resource alerts on CPU, memory and restarts, a check running outside the hosting platform (on the identity server's droplet) probes the site every minute and emails on a change, a public status page at `/status` composes all of it for anyone wondering whether it is just them, and a shared per-IP rate limiter guards the unauthenticated write doors.

**Identity.** Sessions are cookie-based, with argon2id password hashing and an emailed-code path for accounts that never set a password. Signing in, signing up and linking all work over ATProto OAuth (DPoP + PKCE + PAR), and signup issues an identity on Anthers' own Personal Data Server whose holder can seat their own recovery key above Anthers'. The `org.anthers.work` Lexicon is published, and releasing a Work writes its public listing into the creator's own repository — over a held credential for an identity Anthers hosts, or over a narrow `repo:` permission the creator grants for one held elsewhere.

Anthers is not *federated*: there is one hub, one database and one treasury, and no creator runs a node. That is a separate axis from the protocol, which is not optional here — a work's listing belongs in its creator's repository, and the parts that stay put (the works themselves, money, access control) stay put for reasons the wiki's *The AT Protocol* sets out rather than for want of building.

## How It's Built

| Layer | Technology |
|---|---|
| Runtime | Bun — package manager, bundler, test runner, the lot |
| Backend | Hono + Drizzle ORM |
| Frontend | React 19 + React Router 7 + TailwindCSS 4 + DaisyUI 5 |
| Database | Managed Postgres for the hub (SQLite is kept for the future creator-node role) |
| Async jobs | pg-boss — Postgres-backed queue and cron, in a separate worker process |
| Media | FFmpeg (HLS, loudness normalization, waveforms) · sharp · poppler |
| Payments | Stripe Connect |
| Storage | S3-compatible object storage — Cloudflare R2 in production, local filesystem in dev |
| Tooling | Biome 2 · Playwright · DigitalOcean App Platform |

There is no Vite and no PostCSS: Tailwind is integrated through `bun-plugin-tailwind`, and the SPA is built by Bun's own bundler. Bun is the only runtime you need installed.

A few choices worth knowing before reading the code:

- **The money is exact.** Every financial value goes through `decimal.js` with explicit rounding — never a float. The browser never imports it, so the published tables are plain numbers in `packages/shared/src/figures.ts`, maintained beside the model rather than recomputed in the browser. A dial that moves updates that file and every page quoting a figure in the same change.
- **Access is resolved in one place** and delivery is scoped to the Work, so nothing else has to be trusted to get it right.
- **The app makes no off-origin request.** Fonts are self-hosted, the payment SDK is loaded only when it is actually needed, and a test enforces it — a document that claims an absence needs something to keep the absence true.

## Running It Locally

You need [Bun](https://bun.sh), [FFmpeg](https://ffmpeg.org), and Docker (for the dev Postgres). Poppler is optional — without it, everything works except rasterizing an uploaded comic or ebook.

```sh
cp .env.example .env
make install
make dev
```

`make dev` starts a fresh session — its own Postgres and a private AT Protocol network — applies migrations, seeds a dev account and a small catalog, and starts the API, the worker, the web dev server and the admin app. The apps run behind **portless**, so the site answers at `https://anthers.localhost`, the admin app at `https://admin.anthers.localhost`, and the API at `https://api.anthers.localhost` — no fixed ports to collide with another project's. Setting `DEV_ACCOUNT_ADMIN=true` gives your dev address an admin account, whose sign-in code arrives in the session's mail catcher. **Nothing persists between sessions**: stopping `make dev` removes the database, the network and anything uploaded, and the next one starts clean. One-time machine setup for the named URLs (`portless trust` — one sudo prompt — plus `portless service install`) is in [PhD-Wiki `16.09 Dev Servers by Name, Not Port`](obsidian://open?vault=PhD-Wiki&file=16%20Web%20%26%20App%20Engineering%2F16.09%20Dev%20Servers%20by%20Name%2C%20Not%20Port); without it, `PORTLESS=0 bun run dev` serves the same apps on `:3000`/`:3001`/`:8000` as before.

| Command | What it does |
|---|---|
| `make dev` | Everything, in a fresh session: Postgres, network, migrations, API, worker, web |
| `make down` | Stop the dev servers and remove the session |
| `make db-seed` | Re-run the session seed — your dev account, the User Gauntlet's accounts and a small catalog — which `make dev` runs on its own |
| `make verify` | The pre-push gate — typecheck, lint, unit tests, and the full Playwright suite, in CI's order |

`make help` lists the rest. Configuration is documented inline in [`.env.example`](./.env.example); nothing outside it is required to boot.

## License

Anthers' code is licensed under the **Apache License, Version 2.0**. See [`LICENSE.md`](./LICENSE.md). [`NOTICE`](./NOTICE) lists what the license does not cover: the Anthers logo, the text of the legal instruments (which is CC BY 4.0), and third-party files under their own licenses. The license grants no rights to the Anthers name or logo.

A platform that asks creators to trust it with their work and their livelihood should be one they can walk away with, and a permissive license means anybody may take this code and run it. Every version published here stays available under the license it went out with, so if Anthers ever stops being worth trusting, the last good version is the escape hatch.
