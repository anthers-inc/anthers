# ─── Anthers Makefile ───

.PHONY: help install dev dev-api dev-worker dev-web down \
        db-generate db-migrate db-push db-studio db-seed sessions-clean \
        gauntlet-reset gauntlet-clean stripe-webhooks \
        verify verify-inner verify-fast verify-fast-inner verify-docs typecheck test lint lint-fix format \
        ffmpeg-verify \
        e2e-install e2e-preflight screenshots accessibility-audit accessibility-audit-inner test-e2e test-e2e-inner test-e2e-ui test-e2e-ui-inner test-gauntlet test-gauntlet-inner \
        spec-diff spec-apply lex-publish deploy-status promote-version release-notes-audit resource-snapshot resource-alerts webhook-check stripe-walk dev-local \
        worktree worktrees worktree-remove \

# ─── OS detection ───
# Only the desktop-packaging targets care: installers cannot be cross-compiled, so
# each per-platform target must be able to refuse politely when run on the wrong OS.
# Windows has no `uname`, so check its env var first.
ifdef OS
    ifeq ($(OS),Windows_NT)
        UNAME_S := Windows
    else
        UNAME_S := $(shell uname -s 2>/dev/null || echo Windows)
    endif
else
    UNAME_S := $(shell uname -s 2>/dev/null || echo Windows)
endif
ifneq (,$(findstring MINGW,$(UNAME_S)))
    DETECTED_OS := windows
else ifneq (,$(findstring MSYS,$(UNAME_S)))
    DETECTED_OS := windows
else ifneq (,$(findstring CYGWIN,$(UNAME_S)))
    DETECTED_OS := windows
else ifneq (,$(findstring Windows,$(UNAME_S)))
    DETECTED_OS := windows
else ifeq ($(UNAME_S),Linux)
    DETECTED_OS := linux
else ifeq ($(UNAME_S),Darwin)
    DETECTED_OS := macos
else
    DETECTED_OS := linux
endif

# BSD sed (macOS) needs an explicit empty suffix for -i; GNU sed must not have one.
ifeq ($(DETECTED_OS),macos)
    SED_INPLACE := sed -i ''
else
    SED_INPLACE := sed -i
endif

API_PORT ?= 8000

# ─── Playwright browsers ───
# 🚨 **Browsers live with Anthers, not the machine-wide cache** — locally, and shared by every
# worktree. Playwright keys them by BUILD number and prunes builds its own version does not
# reference, so installing browsers for another project deletes the one pinned here. That
# happened on 2026-09-04 and presented as 162 tests failing in two milliseconds each.
#
# The shared `~/.cache/ms-playwright-anthers` keeps that property — another project's install
# still cannot reach it — while every worktree of this repository shares one copy instead of
# downloading its own into node_modules, which `make worktree` would otherwise cost ~646 MB a
# piece. The path names Anthers so a stale pruning script from elsewhere has no reason to look.
#
# ⚠️ **Not in CI, deliberately.** A runner is ephemeral and has no other project to collide
# with, and `ci.yml` caches `~/.cache/ms-playwright` keyed on the lockfile — pointing that cache
# at a second directory would defeat it for no benefit.
ifndef CI
export PLAYWRIGHT_BROWSERS_PATH := $(HOME)/.cache/ms-playwright-anthers
endif

WEB_PORT ?= 3000
STUDIO_PORT ?= 3001

help: ## Show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | sort | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-20s\033[0m %s\n", $$1, $$2}'

# ─── Application ───

install: ## Install all dependencies
	bun install
	@$(MAKE) --no-print-directory hooks

# Git only runs hooks it finds in .git/hooks, which isn't tracked — so a hook
# committed to the repo does nothing until each clone is pointed at it. This is
# that step, folded into `make install` so a fresh clone is covered without
# anyone remembering. Undo with: git config --unset core.hooksPath
hooks: ## Point git at the repo's tracked hooks (.githooks/)
	@git config core.hooksPath .githooks
	@echo "git hooks → .githooks (pre-push verifies the push: 'make verify' to main or release, 'make verify-fast' to a task branch, 'make verify-docs' when only markdown changed; bypass with git push --no-verify)"

# Secrets come from the "Anthers Dev" Bitwarden project, not from `.env`. `bws run` sets
# REAL environment variables, and those beat Bun's `.env` loading, so a stale line left in
# `.env` cannot shadow the vault.
#
# When bws is unavailable this refuses, on the same reasoning as `spec-apply`: the vault is
# the secrets' one home and this Makefile's lanes read from nothing else, so there is
# nothing to fall back to. Dev used to keep a fill-the-keys-into-`.env` list here, which is
# exactly the hole the test lanes strip against — `scripts/stripe-secrets-off.ts` — and a
# refusal at the source is what leaves that strip as the *only* consumer of a filled-in line.
dev: ## Start dev with secrets from the "Anthers Dev" Bitwarden project
	@if command -v bws >/dev/null 2>&1 && [ -s "$$HOME/.config/bws/anthers-dev-token" ]; then \
		PID=$$(bun run scripts/bws-project-id.ts dev) || exit 1; \
		BWS_ACCESS_TOKEN=$${BWS_ACCESS_TOKEN:-$$(cat $$HOME/.config/bws/anthers-dev-token)} \
			bws run --project-id $$PID -- '$(MAKE) dev-local'; \
	else \
		echo "  -> bws is unavailable, and dev secrets live in the \"Anthers Dev\" Bitwarden"; \
		echo "     project — never in .env any more, so there is nothing to fall back to."; \
		echo "     Restore the dev machine account (its token belongs at"; \
		echo "     ~/.config/bws/anthers-dev-token) and run make dev again."; \
		exit 1; \
	fi

# 🚨 **Every `make dev` starts from nothing and leaves nothing.** `scripts/session.ts` brings up a
# fresh database and a private AT Protocol network, migrates, seeds it (`bun run db:seed`: your dev
# account, the User Gauntlet's creator and viewer, and the media fixture's catalog with its records
# on the network, each a real identity), runs the servers, and removes all of it when they stop —
# including after a crash, which the next session cleans up. Every email the servers send lands in
# the session's mail catcher at http://localhost:8025 rather than in a real inbox. Anything set up by hand during a session is gone when it ends; a file-change restart
# under `bun --watch` is not an end.
# 🚨 **A dev server owns a name, not a port.** The three apps bind ephemeral ports allocated
# by the portless proxy (`portless.json`), and the world reaches them as
# `https://anthers.localhost` / `admin.anthers.localhost` / `api.anthers.localhost`. Nothing
# here ever claims :3000/:3001/:8000, so two projects' dev sessions cannot collide — the
# failure this file's kill-loops used to manage is inexpressible in this shape. The escape
# hatch is `PORTLESS=0 bun run dev` (scripts/dev.ts), which serves on this machine's
# conventional ports for contributors who have not installed the proxy — and it is also the
# one shape the Bluesky door's ceremony can be walked by hand in, because the ceremony's
# redirect is a literal 127.0.0.1:8000 and the proxy world answers it nowhere. Under the
# escape hatch one dev session runs at a time, on the loopback jar the ceremony shares.
#
# A second `make dev` in the same checkout is still refused, by pid file rather than port: the
# session's database and network are per-run, and sharing them across two runs is the failure
# the refusal guards against. A different checkout — a worktree — gets its own session with its
# own id and free ports (scripts/session.ts derives the id from the branch, as portless derives
# the route names), so a worktree's dev runs beside the main checkout's and neither touches the
# other. Nothing per-checkout does: only the fixed ports and the name `anthers.localhost` are
# singletons, and both already belong to the main checkout. `make down` stops only the calling
# checkout's session.
#
# The setup that makes this work is one command per machine — see
# `packages/web-shared/src/lib/rpc.ts` beside the `portless.json` at the root for what
# lands where.
dev-local: ## Start dev without the vault wrapper (internal; what make dev runs)
	@for PIDFILE in .dev.pid .dev-api.pid; do \
		DEV_PID=$$(cat $$PIDFILE 2>/dev/null); \
		if [ -n "$$DEV_PID" ] && kill -0 $$DEV_PID 2>/dev/null; then \
			echo "  -> A dev session is already running in this checkout (pid $$DEV_PID, $$PIDFILE)."; \
			echo "     Refusing to start a second here; 'make down' stops it first. A worktree's"; \
			echo "     dev session is its own, and may run beside this one."; \
			exit 1; \
		fi; \
	done
	@bun run scripts/session.ts dev --pid-file .dev.pid -- \
		sh -c 'bun run db:seed && exec bun run dev'

# The API alone still needs a database, so it starts its checkout's dev session itself — which
# means one `make dev` and one `make dev-api` cannot run in the same checkout, and the session
# refuses rather than letting the two share one. A worktree's `make dev-api` is its own session,
# beside its checkout's `make dev`… of the same branch, where the same refusal applies.
dev-api: ## Start API dev server only, in its own dev session
	@bun run scripts/session.ts dev --pid-file .dev-api.pid -- \
		sh -c 'bun run db:seed && exec bun run dev:api'

# The worker joins the dev session a `make dev-api` started rather than starting its own, since a
# worker with a database of its own would have nothing to work on.
dev-worker: ## Start background job worker only, inside the running dev session
	@bun run scripts/session.ts attach dev -- bun run dev:worker

dev-web: ## Start web dev server only
	@setsid bun run dev:web & DEV_PID=$$!; \
	echo $$DEV_PID > .dev-web.pid; \
	trap "kill -- -$$DEV_PID 2>/dev/null || kill $$DEV_PID 2>/dev/null || true; rm -f .dev-web.pid" EXIT; \
	wait $$DEV_PID 2>/dev/null; \
	rm -f .dev-web.pid

down: ## Stop everything
	@echo "Stopping dev servers..."
	@FOUND=0; \
	for PIDFILE in .dev.pid .dev-api.pid .dev-worker.pid .dev-web.pid; do \
		DEV_PID=$$(cat $$PIDFILE 2>/dev/null); \
		if [ -n "$$DEV_PID" ]; then \
			kill -- -$$DEV_PID 2>/dev/null || kill $$DEV_PID 2>/dev/null || true; \
			rm -f $$PIDFILE; \
			echo "  -> Killed dev server process group (pid $$DEV_PID, $$PIDFILE)"; \
			FOUND=1; \
		fi; \
	done; \
	if [ "$$FOUND" = "0" ]; then \
		echo "  -> No pid files found."; \
		if command -v portless >/dev/null 2>&1; then \
			for PID in $$(bun run scripts/portless-down.ts 2>/dev/null || true); do \
				kill $$PID 2>/dev/null && echo "  -> Killed portless process (pid $$PID)" && FOUND=1 || true; \
			done; \
			portless prune >/dev/null 2>&1 || true; \
		fi; \
	fi; \
	if [ "$$FOUND" = "0" ]; then \
		echo "  -> Nothing to do — no live dev servers and no stale portless routes."; \
	fi

# ─── Worktrees: one checkout per task (scripts/worktree.ts) ───────────────────
# A parallel working environment as a feature of the repository rather than of any one
# harness — Claude Code, OpenCode and a plain terminal all build the same worktree from the
# same command. `NAME` is a named variable (like APPLY=1 / CHECK=1 above), never a bare word:
# Make reads a bare word as a goal, so `make worktree signup-page` would ask for a target
# called `signup-page` rather than pass the name.
#
# The branch is named exactly for the task and tracks nothing (see scripts/worktree.ts), and
# removal refuses on work it would lose unless FORCE=1.

worktree: ## Create or reopen .worktrees/NAME on branch NAME (FROM=<ref> to change the base)
	@test -n "$(NAME)" || { echo "usage: make worktree NAME=<name> [FROM=<ref>]"; exit 1; }
	bun run scripts/worktree.ts create "$(NAME)" $(if $(FROM),--from $(FROM),)

worktrees: ## List every worktree with its branch
	@bun run scripts/worktree.ts list

worktree-remove: ## Remove .worktrees/NAME, refusing on work that would be lost (FORCE=1 to override)
	@test -n "$(NAME)" || { echo "usage: make worktree-remove NAME=<name> [FORCE=1]"; exit 1; }
	bun run scripts/worktree.ts remove "$(NAME)" $(if $(FORCE),--force,)

# ─── Sessions: the database and the AT Protocol network (scripts/session.ts) ───
# There is no standing dev database. Each `make dev` and each test run brings up its own Postgres
# and its own private AT Protocol network, and removes both when it ends; `bun test` does the same
# on its own (scripts/session-preload.ts). Prod uses DO Managed Postgres.
#
# 🚨 The network is the only place anything may write AT Protocol records. A record on a real
# server is world-readable the moment it lands, and an identity registered with the real
# directory is permanent; the session's network brings its own directory, and `network.mjs`
# refuses to start unless its server is pointed at it.
#
# The targets below act on the RUNNING dev session, so start `make dev` first.

SESSION_DEV := bun run scripts/session.ts attach dev --

db-generate: ## Generate Drizzle migration from schema changes
	bun run db:generate

db-migrate: ## Apply pending migrations to the running dev session (make dev migrates on its own)
	$(SESSION_DEV) bun run db:migrate

db-push: ## Push schema directly to the running dev session (no migration files)
	$(SESSION_DEV) bun run db:push

db-studio: ## Open Drizzle Studio on the running dev session's database
	$(SESSION_DEV) bun run db:studio

db-seed: ## Re-run the session seed in the running dev session (make dev runs it on its own)
	$(SESSION_DEV) bun run db:seed

gauntlet-reset: ## Reset the User Gauntlet fixture in the running dev session
	$(SESSION_DEV) bun run db:gauntlet
	$(SESSION_DEV) bun run db:gauntlet:media

gauntlet-clean: ## Remove the User Gauntlet fixture from the running dev session
	$(SESSION_DEV) bun run db:gauntlet:clean

# A session removes its own containers when it ends, and the next session removes any a crash left
# behind — so this is only for reclaiming them without starting anything.
sessions-clean: ## Remove every session container and directory whose run has ended
	@bun -e 'import { clearAbandonedSessions } from "./scripts/session.ts"; await clearAbandonedSessions()'

stripe-webhooks: ## Forward Stripe test webhooks to the local API (run alongside `make dev`; needs the Stripe CLI; key from the vault)
	@command -v stripe >/dev/null 2>&1 || { echo "  Stripe CLI not found — install it (and optionally run 'stripe login')."; exit 1; }
	@API_PORT=$(API_PORT) bun run scripts/stripe-webhooks-forward.ts

# ─── Quality ───

# The verify lane's lock: `make verify`, the browser targets and a full `bun test` (through
# the test preload, `scripts/heavy-run.ts`) take one machine-wide `flock`
# (the repository's cache/heavy-run.lock, shared by every worktree) and take turns, because two heavyweight suites
# side by side oversubscribe the machine — the failure was a different untouched spec
# failing on every side-by-side run, passing in isolation, from 2026-10-03 and again from
# 2026-10-09. The suites share nothing by design (each brings its own session); only the
# CPU lane serializes. `scripts/heavy-run.sh` exports ANTHERS_HEAVY_RUN_HELD, so the full
# `bun test` inside `verify` does not deadlock on its own parent's lock. Deliberately
# lock-free: editing, `make dev`, scoped `bun test <path>` runs, and the cheap checks.

verify: ## Run everything CI runs: typecheck, lint, unit tests, full Playwright (heavy — waits behind another session's run when one is live)
	@test -z "$(E2E_FILES)" || { echo "make verify never scopes the browser suites — the push gate runs every suite; unset E2E_FILES or scope an interactive run with make test-e2e" >&2; exit 64; }
	@sh scripts/heavy-run.sh make --no-print-directory verify-inner

# `verify`'s inner body, under the lock the wrapper above holds. Never run it directly —
# `make verify` is the serialized door. The green run stamps the tree it ran
# (scripts/verify-stamp.ts, only when tracked files are clean) so the next push of this
# head's commit does not re-run the whole suite (see .githooks/pre-push).
verify-inner:
	bun run typecheck
	bun run lint
	bun run lex:check
	bun run db:snapshots
	bun run scripts/promote-version.ts --check
	bun test
	$(MAKE) e2e-preflight
	$(SESSION_BROWSER) bunx playwright test
	bun run scripts/verify-stamp.ts write verify

# `verify-fast` is what a push to a task branch verifies at the gate: everything except
# what spins up Playwright. The browser suites still run — in CI, on the PR head — where
# they run parallel and free, rather than serializing under the machine-wide lock the way
# a local run does. The tier's stamp is a fast stamp, which satisfies only a fast push; the
# full suite's stamp satisfies everything (see scripts/verify-stamp.ts). Pushes to
# `main` or `release` keep the whole `verify` regardless of what they change: `release` is
# the deploy gate, and `main` is the branch every pull request lands on.
verify-fast: ## Run what a task-branch push verifies: typecheck, lint, the unit suites — no Playwright (the browser suites run in CI)
	@sh scripts/heavy-run.sh make --no-print-directory verify-fast-inner

# `verify-fast`'s inner body, under the same lock shape as `verify`: the wrapper holds the
# heavy-run lock, and the test preload inside `bun test` sees the lock already held.
verify-fast-inner:
	bun run typecheck
	bun run lint
	bun run lex:check
	bun run db:snapshots
	bun run scripts/promote-version.ts --check
	bun test
	bun run scripts/verify-stamp.ts write verify-fast

# The part of `verify` that can see a markdown file, which the pre-push hook runs instead of
# `verify` when every file a push changes is markdown. Biome is here because it is cheap and
# would be the first to notice if it learned to read markdown; the two guards scan the
# repository's own documents. A new check that reads markdown belongs here as well, and
# `scripts/pre-push-hook.test.ts` refuses a guard under `scripts/` that names a tracked
# markdown file or walks `git ls-files` without being listed.
verify-docs: ## Run only the checks that read markdown (the pre-push hook's docs-only path)
	bun run lint
	bun test scripts/american-spelling-guard.test.ts scripts/credential-shape-guard.test.ts

# ─── The pinned FFmpeg build (scripts/install-ffmpeg.sh) ───
# Both images carry one static FFmpeg, and it is the encoder that decides what a transcode
# produces. `make verify` cannot see this — it does not build images — so this is the loop
# for moving the pin: build both, then hold the two version lines against each other. A bump
# that updated one image and not the other fails here rather than as a difference in
# production nobody can attribute.
ffmpeg-verify: ## Build both images and prove they carry the same pinned FFmpeg
	docker build -f .github/ci-image/Dockerfile -t anthers-ci:ffmpeg-check .
	docker build -f apps/api/Dockerfile -t anthers-api:ffmpeg-check .
	@ci="$$(docker run --rm anthers-ci:ffmpeg-check ffmpeg -version | head -1)"; \
	api="$$(docker run --rm anthers-api:ffmpeg-check ffmpeg -version | head -1)"; \
	if [ "$$ci" != "$$api" ]; then \
		echo "the two images carry different FFmpeg builds:" >&2; \
		echo "  ci:  $$ci" >&2; \
		echo "  api: $$api" >&2; \
		exit 1; \
	fi; \
	echo "$$ci"

# The browser suite's own session: a database, a network, and free ports for the API and the
# preview server, which is what lets it run beside `make dev` on :8000.
SESSION_BROWSER := cd apps/web && bun run ../../scripts/session.ts browser --

typecheck: ## Run TypeScript type checking
	bun run typecheck

test: ## Run the unit and integration suites, in a session of their own (a full run queues behind another session's heavy run)
	bun test

lint: ## Check linting with Biome
	bun run lint

lint-fix: ## Lint + apply safe fixes with Biome
	bun run lint:fix

format: ## Format code with Biome
	bun run format

# ─── Browser testing (Playwright) ───
# Drives Playwright's own bundled Chromium (not your installed browser). See
# apps/web/tests/README.md for the three layers.

# CORS_ONLY=1 is the one mode that needs no credentials — a preflight is an unauthenticated
# OPTIONS, and the non-secret STORAGE_* come from .do/app.yaml — which is why deploy-watch
# runs it hourly. The other two modes need the runtime key and stay manual.
storage-check: ## Inspect the live R2 buckets' ACL/policy/CORS posture (WRITE_PROBE=1 round-trips a test object; CORS_ONLY=1 preflights only, no secrets)
	bun run apps/api/scripts/storage-posture.ts $(if $(WRITE_PROBE),--write-probe,) $(if $(CORS_ONLY),--cors-only,)

# Deliberately NOT part of `verify`: it needs doctl authenticated against DigitalOcean,
# which CI has no token for and a fresh clone has no reason to. Run it when you touch
# .do/app.yaml, and after any deploy that was supposed to change configuration — those
# are the moments the two specs part company. See 42.05 Deployment Runbook.
spec-diff: ## Compare .do/*.yaml against the LIVE App Platform specs (DOCTL_CONTEXT=anthers for the Anthers account)
	bun run scripts/spec-diff.ts

# The ONLY safe way to push .do/app.yaml at production. Never run `doctl apps update
# --spec .do/app.yaml` by hand: the committed file declares secrets with no value, and
# App Platform reads that as "set them to empty" — which is exactly how all seven
# app-level secrets were wiped on 2026-08-15. This merges the live secret values (and
# any live-only fields, like `features`) into the committed spec before sending it.
# Dry run by default; APPLY=1 to actually update. See scripts/spec-apply.ts.
spec-apply: ## Apply .do/app.yaml, preserving live secrets (APPLY=1 sends, FROM_BWS=1 pulls from Bitwarden)
	bun run scripts/spec-apply.ts $(if $(APPLY),--apply,) $(if $(ALLOW_REMOVE),--allow-remove,) $(if $(FROM_BWS),--from-bws,)

# The Lexicon publish door (scripts/atproto-publish-lexicon.ts), make-shaped. Plain
# `make lex-publish` prints every schema's status and plan and writes nothing — the moment
# to read the Lexicon. WRITE=1 publishes to the node that holds anthers.org — its identity
# server, `pds.anthers.social` — as that account: 🛑 irreversible,
# and a person's act. The gates stay with the script, which holds them under any wrapper —
# it refuses a run without a terminal or under CI, makes the runner type each changed NSID
# back, and takes the identity's password hidden (never a flag) — so this
# recipe carries no gate of its own and relaxes none of the script's. A rehearsal runs
# against a dev session's own network, by hand or in an agent session: the same command
# with `--service http://localhost:<that session's PDS port> --identifier <a dev account>`
# is detected off-network and touches nothing real and nothing committed. After a real
# publish, commit the refreshed copy the script writes into `lexicons-published/`.
# Retiring is a hand-run `--retire`, never this target.
lex-publish: ## Publish org.anthers.* Lexicons (dry run by default; WRITE=1 to publish — irreversible, person-gated by the script)
	bun run scripts/atproto-publish-lexicon.ts $(if $(WRITE),--write,) --service https://pds.anthers.social --identifier anthers.org

# Compare the commit App Platform is actually serving against what `release` points
# at. `deploy_on_push` is false on every component, so a push to release that the CI
# `deploy` job never ran on (billing, a failing upstream job) succeeds and deploys
# nothing — and nothing local or phase-only can tell the difference. This asserts the
# live deployment's source_commit_hash against release. DOCTL_CONTEXT=anthers for the
# Anthers account; REF=origin/release to compare against an arbitrary ref.
deploy-status: ## Assert the live deployment's commit matches release (DOCTL_CONTEXT=anthers)
	bun run scripts/deploy-status.ts

# The version half of a promote: compute the next calver release version and rewrite
# the committed APP_VERSION constant (`packages/shared/src/version.ts`) to it. The
# bump then goes through a PR like any other change — this target never pushes. The
# printed next steps carry the rest of the promote flow, including the tag CI applies.
promote-version: ## Compute and commit the next calver version into APP_VERSION
	bun run scripts/promote-version.ts

# The promote's gate, run as CI's deploy job's first step: every released version
# must have an entry in apps/web/src/content/release-notes.ts. Run by hand with the
# /promote command, which backfills what this names before the bump's PR merges.
release-notes-audit: ## Assert every released version has release-notes entry
	bun run scripts/release-notes-audit.ts

# One resource snapshot of the live App Platform app, appended to resource_snapshots — the
# trend behind the admin console's Resources section. A local operator script by design:
# the app holds no DO credentials, so it cannot read its own metrics. Run daily (the
# docblock carries the cron line); DOCTL_CONTEXT=anthers for the Anthers account.
resource-snapshot: ## Append a live resource snapshot to resource_snapshots (DOCTL_CONTEXT=anthers)
	bun run scripts/resource-snapshot.ts

# Wire the App Platform metric alerts (CPU, memory, restarts) to OPS_ALERT_EMAIL. Renders the
# spec fragments to paste into .do/app.yaml (apply with spec-apply — this script never runs
# `doctl apps update --spec` itself), then verifies the live alerts and fixes destinations.
resource-alerts: ## Verify App Platform metric alerts and set their destinations (DOCTL_CONTEXT=anthers)
	bun run scripts/resource-alerts.ts

# The one door to the production database. Fetches doadmin's connection string from
# DigitalOcean at run time and injects it into the environment of the command you name —
# the URI never reaches a command line or this Makefile, so it never lands in a session
# transcript (that is how the 2026-10-03 audit's `PGPASSWORD` leak happened). The wrapper
# also refuses a URI with an inline password if one somehow reaches its stdin. Example:
#   make prod-db CMD="bun run admin:account list"
# Extra arguments to the doctl fetch (never secrets): ARGS="--output json".
# Deliberately NOT part of `verify`: needs doctl authenticated against the Anthers
# account (DOCTL_CONTEXT=anthers) and reaches production; see the Runbook.
prod-db: ## Run CMD (e.g. `bun run admin:account list`) against production, DATABASE_URL injected
	@if [ -z "$(CMD)" ]; then echo 'Usage: make prod-db CMD="bun run admin:account list"' >&2; exit 64; fi
	@bun run scripts/prod-db.ts --cmd "$(CMD)" $(ARGS)

# Assert Stripe can actually reach the webhook and that production holds secrets that work.
# Production once ran for weeks with no registered endpoint and a `stripe listen` secret
# copied from a developer's .env, and nothing anywhere noticed. Needs `bws` (vault read) and
# reaches the network, so it is not part of `verify` — same reasoning as spec-diff.
webhook-check: ## Assert Stripe's webhook endpoints and that prod's signing secrets work
	bun run scripts/webhook-check.ts

# Re-send the buyer's receipt for one production transaction the receipts machinery
# arrived too late for (the first live charge, 2026-10-07, predates receipts). Composes
# the two production doors: the rows through prod-db (the connection string injected,
# never typed) and the Resend key through the Anthers Prod Bitwarden project (environment
# injection, never an argument). Latched on receipt_sends, so it is safe to run twice.
#   make receipt-replay INTENT=pi_…
receipt-replay: ## Re-send a past transaction's buyer receipt (INTENT=pi_… or REFUND=re_…)
	@if [ -z "$(INTENT)" ] && [ -z "$(REFUND)" ]; then \
		echo 'Usage: make receipt-replay INTENT=pi_…  (or REFUND=re_…)' >&2; exit 64; fi
	@PID=$$(bun run scripts/bws-project-id.ts prod) || exit 1; \
	BWS_ACCESS_TOKEN=$${BWS_ACCESS_TOKEN:-$$(cat $$HOME/.config/bws/anthers-prod-token)} \
		bws run --project-id $$PID -- '$(MAKE) prod-db "CMD=bun run scripts/receipt-replay.ts$(if $(INTENT), --intent $(INTENT),)$(if $(REFUND), --refund $(REFUND),)"'

# A completed Badge checkout should leave a trialing subscription for the next 1st. If a
# partial webhook failure leaves the charge and holding without one, this repairs the named
# accounts, using each charge's own date for the day-exact reduction. Dry run unless APPLY=1.
#   make repair-badge-recurrences HANDLES="amaiguri.bsky.social parkerhdavis.com" APPLY=1
repair-badge-recurrences: ## Repair a missed Badge recurrence for named handles (APPLY=1 to write)
	@if [ -z "$(HANDLES)" ]; then \
		echo 'Usage: make repair-badge-recurrences HANDLES="@handle1 @handle2" [APPLY=1]' >&2; exit 64; fi
	@PID=$$(bun run scripts/bws-project-id.ts prod) || exit 1; \
	BWS_ACCESS_TOKEN=$${BWS_ACCESS_TOKEN:-$$(cat $$HOME/.config/bws/anthers-prod-token)} \
		bws run --project-id $$PID -- '$(MAKE) prod-db "CMD=bun run apps/api/src/scripts/repair-badge-recurrences.ts $(if $(APPLY),--apply,) $(HANDLES)"'

# Support from signup through settlement against test-mode Stripe, on a test clock. Needs `bws`
# (the Anthers Dev key) and the network, and takes a few minutes, so it is not part of `verify`.
# Run it after changing how invoices are read, discounted, recorded or settled — hand-built
# invoices cannot tell a right reading of Stripe's fields from a wrong one.
stripe-walk: ## Walk support through test-mode Stripe: charge, discount, record, settle
	bun run scripts/stripe-walk.ts

e2e-install: ## Install the Chromium build Playwright drives (one-time)
	bunx playwright install chromium

# Refuses, and names the command that fixes it, for the two environment failures that both
# present as every test failing instantly. See scripts/e2e-preflight.ts.
e2e-preflight: ## Assert the browser Playwright drives can launch
	@bun run scripts/e2e-preflight.ts

screenshots: ## Screenshot routes and flag JS errors (ROUTES="/a /b" to override)
	cd apps/web && bun run build.ts && bun run scripts/screenshot.ts $(ROUTES)

accessibility-audit: e2e-preflight ## Audit web routes for accessibility with axe-core and a keyboard walk (heavy — waits behind another session's run when one is live)
	@sh scripts/heavy-run.sh make --no-print-directory accessibility-audit-inner

# Inner body under the heavy-run lock the wrapper holds — run the make target, never this.
accessibility-audit-inner:
	$(SESSION_BROWSER) bun run scripts/accessibility-audit.ts

measure-web: ## Measure the production web build's landing page over local HTTP/2 (decoded bytes per response)
	bun run scripts/measure-web.ts

test-e2e: e2e-preflight ## Run the Playwright e2e suite in its own session (heavy — waits behind another session's run when one is live)
	@sh scripts/heavy-run.sh make --no-print-directory test-e2e-inner

# Inner bodies of the browser targets, under the lock the wrappers above hold — run the
# make target, never these.
#
# `E2E_FILES` scopes a run to a space-separated list of specs, forwarded as Playwright's
# positional file filter (`make test-e2e E2E_FILES="tests/e2e/login-code.e2e.ts"`), with
# paths resolving against apps/web, where the session wrapper cds. Empty by default — the
# token expands to nothing and the run is the full suite. The command-line or environment
# form feeds the inner recipe directly (MAKEFLAGS / env), which is why the wrapper's argv
# carries nothing about scope. The gate (`make verify`) refuses the variable on purpose:
# a push verifies every suite. A scoped run still holds the heavy-run lock — the lane's
# footprint (browsers, servers, the API's session) is what the lock is sized to, so the
# scoping trims specs, never the lane.
test-e2e-inner:
	$(SESSION_BROWSER) bunx playwright test $(E2E_FILES)

test-e2e-ui: e2e-preflight ## Run the Playwright e2e suite in UI mode, in its own session (heavy — waits)
	@sh scripts/heavy-run.sh make --no-print-directory test-e2e-ui-inner

test-e2e-ui-inner:
	$(SESSION_BROWSER) bunx playwright test --ui $(E2E_FILES)

test-gauntlet: e2e-preflight ## Run the User Gauntlet spec pass in its own session (heavy — waits)
	@sh scripts/heavy-run.sh make --no-print-directory test-gauntlet-inner

test-gauntlet-inner:
	$(SESSION_BROWSER) bunx playwright test --project=gauntlet $(E2E_FILES)


# ─── Desktop Studio (Tauri) ───
# The desktop shell wraps the SAME apps/web build the site serves, opening it at /creator.
# Its package scripts are deliberately not named dev/build, so the root's
# `--filter '*'` globs can't launch a window during `make dev` or force a Rust
# build on every web build — drive them from here instead.
#
# Debug builds point at the local dev API (http://localhost:8000), so `make dev`
# in another terminal is the expected companion. Override for other hosts with
# ANTHERS_API_BASE.

# The desktop app moved to its own repository on 2026-08-14:
#   https://github.com/anthers-inc/anthers-desktop
# It consumes this app's BUILD (apps/web/dist) rather than any package here — clone it
# beside this repo and its `bun run dev` builds the web app from the sibling checkout.
# Its installers, code signing and release flow live there, on their own cadence.

.DEFAULT_GOAL := help
