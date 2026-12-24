<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<!-- Copyright © 2025-2026 Dankest, LLC -->

# XChain Platform Node

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.9-blue" alt="Version">
  <img src="https://img.shields.io/badge/tests-5%2C512%2B%20passing-brightgreen" alt="Tests">
  <img src="https://img.shields.io/badge/node-%3E%3D22-green" alt="Node">
  <img src="https://img.shields.io/badge/license-AGPL--3.0--or--later-blue" alt="License">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/coverage-unit%20%7C%20integration%20%7C%20e2e%20%7C%20smoke%20%7C%20boundary%20%7C%20security%20%7C%20fuzz%20%7C%20chaos%20%7C%20regression%20%7C%20performance%20%7C%20mutation-brightgreen" alt="Coverage">
</p>

CLI management and orchestration tool for the XChain Platform. Installs, configures, and manages all XChain services and coin nodes (bitcoind, litecoind, and dogecoind today; any Bitcoin-RPC-compatible UTXO chain can be added by configuration) as Docker containers. Generates per-service environment variables from a two-layer configuration system, manages LevelDB state, provisions MariaDB databases, and provides multi-pane log monitoring.

## Features

- **Multi-chain orchestration**: manages Bitcoin, Litecoin, and Dogecoin today across mainnet, testnet, and regtest; each chain/network gets its own Docker network and container set
- **Order-independent argument parsing**: CLI arguments auto-classified as service, coin, network, or branch name regardless of position
- **Docker container lifecycle**: install, start, stop, restart, update, uninstall, and reset services with single commands
- **Configuration generation**: two-layer system (hardcoded defaults + config file overrides) producing 40+ environment variables per service
- **Crypto node management**: downloads the Bitcoin Core, Litecoin, and Dogecoin binaries (the chains supported today) from official sources with SHA-256 verification; includes per-chain regtest tuning applied automatically
- **Database orchestration**: provisions shared MariaDB, creates per-service databases and users with subnet-based permissions
- **Bootstrap snapshots**: create and restore gzipped snapshots of UTXO tracker, decoder, and indexer data; integrity is double-verified with SHA-256 checksums and a detached Ed25519 signature pinned to a bundled public key
- **Validator mode**: `validator init` generates an Ed25519 signing key and capabilities config; the hub boots in PBFT validator mode when a key is present
- **Anonymous telemetry**: opt-out usage ping reports service versions and running module set; IP is never stored; respects `--no-telemetry`, env var, or preference file
- **Multi-pane monitoring**: Blessed terminal UI showing live logs from up to 6 containers in split-screen
- **Pre-flight checks**: Docker verification, directory creation, LevelDB open, remote version fetch, Docker network creation, and stale container-registry GC on every command
- **Go-live gate**: asserts safe launch settings together at the one chokepoint every service deploy passes through; warns pre-launch, refuses a mainnet write surface once `XCHAIN_NODE_GO_LIVE=1` is set (escape hatch: `XCHAIN_NODE_SKIP_GO_LIVE_GATE=1`, logged loudly)
- **Skew guard**: refuses an `update` that would deploy a downstream module (e.g. the indexer) past the hub version it requires, per a `xchainRequiresHub` minimum-semver field in the module's own `package.json`
- **Container auto-discovery**: rebuilds the module-to-container-ID registry from `docker ps -a` when it drifts from LevelDB state, since container names deterministically encode module/coin/network
- **Credentials persistence**: accepted MariaDB root passwords persist per-OS-user to `~/.xchain-node/credentials.json` (0600), ping-verified and reused as a non-interactive fallback
- **State persistence**: LevelDB maps each module to its 64-char container ID via composite keys
- **execFile security**: all child process calls use `execFile` with array arguments, eliminating shell injection
- **Input validation**: branch name, port, and container ID validation with strict regex enforcement
- **1,636+ tests**: unit, integration, e2e, smoke, boundary, security, fuzz, chaos, regression, performance, and mutation testing

## Documentation

Full xchain-node documentation is available in the [xchain-documentation](https://github.com/XChain-Platform/xchain-documentation/tree/master/components/node) repository:

| Document | Description |
|---|---|
| [README](https://github.com/XChain-Platform/xchain-documentation/blob/master/components/node/README.md) | Overview, features, installation, quick start, scripts, dependencies |
| [Architecture](https://github.com/XChain-Platform/xchain-documentation/blob/master/components/node/architecture.md) | Data pipeline position, internal components, source files, runtime directory structure |
| [Configuration](https://github.com/XChain-Platform/xchain-documentation/blob/master/components/node/configuration.md) | Config file system, generated environment variables, naming conventions, internal constants |
| [Operations](https://github.com/XChain-Platform/xchain-documentation/blob/master/components/node/operations.md) | CLI commands reference, global options, parameters, troubleshooting |

## Quick Start

```bash
git clone https://github.com/XChain-Platform/xchain-node.git
cd xchain-node
npm install
npm link
```

Install all services for Bitcoin regtest:

```bash
xchain-node install master all bitcoin regtest
```

Check status:

```bash
xchain-node ps
```

Start/stop:

```bash
xchain-node stop all bitcoin regtest
xchain-node start all bitcoin regtest
```

The `start`, `stop`, `restart`, and `uninstall` commands leave the shared explorer
out when `all` is scoped to one chain, because one explorer serves every chain. Name it directly
when needed, for example `xchain-node restart explorer`.

### Run a validator

By default the bundled `xchain-hub` runs as a standalone config oracle. To run it
as a full validator (P2P + PBFT + capability staking), generate a validator
identity first. This is offline and needs no running stack:

```bash
xchain-node validator init --network testnet --p2p-addr <your-public-host>:10002
```

It generates an Ed25519 signing key, a BTC **stake wallet** and a DOGE
**publisher wallet** (all `0600` under `config/validator/`, git-ignored), prints
the **pubkey to stake XCHAIN to** and the **two addresses to fund**, and writes
`capabilities.json` under `config/validator/hub-caps/` already pointed at the
DOGE wallet, plus the signer module the hub loads to publish price rounds and
anchors from it. Seed nodes, network and the testnet oracle epoch default to
the federation's values. To use keys you already hold (a vanity address, say),
add `--import-stake-key` / `--import-doge-key`; each prompts for the WIF with
echo off.

Fund the two addresses, then stake and start:

```bash
xchain-node validator stake              # dry run: balances and the plan
xchain-node validator stake --broadcast  # mints XCHAIN on testnet if short, then STAKEs
xchain-node install master xchain-hub    # boots in validator mode, signer mounted
xchain-node validator status             # pubkey, network, wallets, peers, capabilities
```

The full walkthrough, including the BTC indexer the hub needs and how to verify
membership on the explorer, is `xchain-documentation/operations/run-a-validator.md`.

## Host environment variables

Six env vars override where xchain-node stores its filesystem state. Set them in the shell or systemd unit before running `xchain-node install`. The data, temporary, modules, crypto-node, and config directories fall back to paths inside this repo if unset, so existing installs are unaffected. The command lock defaults to `~/.xchain-node/command.lock`.

| Variable | What goes here |
|---|---|
| `XCHAIN_NODE_DATA_DIR` | Per-coin state + bootstrap output archives (tens to hundreds of GB) |
| `XCHAIN_NODE_TMP_DIR` | Bootstrap inner work archives (tens of GB during bootstrap ops) |
| `XCHAIN_NODE_MODULES_DIR` | Git clones of sibling xchain-* repos |
| `XCHAIN_NODE_CRYPTO_NODES_DIR` | Downloaded coin-node binaries |
| `XCHAIN_NODE_CONFIG_DIR` | Generated per-service `.env` files |
| `XCHAIN_NODE_LOCK_DIR` | Directory for the cross-process command lock (`command.lock` and its reclaim marker); its filesystem must support hard links |

On boxes with a small `/` partition and a large data volume (e.g., OVH RISE-3 with `/misc`), point `DATA_DIR` and `TMP_DIR` at the large volume before installing. Full docs in [CONFIGURATION.md](https://github.com/XChain-Platform/xchain-documentation/blob/master/components/node/configuration.md).

### Unattended MariaDB installs

Set `XCHAIN_NODE_DB_ROOT_PASSWORD` before an unattended install so xchain-node can initialize its bundled MariaDB container without prompting:

```bash
export XCHAIN_NODE_DB_ROOT_PASSWORD='replace-with-a-strong-password'
xchain-node install master all bitcoin regtest
```

Supply the value through your deployment's secret manager, and do not commit it to the repository. On a fresh install, xchain-node uses it as the MariaDB root password and saves the accepted credential in `~/.xchain-node/credentials.json` with mode `0600` for later non-interactive commands. If the container already exists, xchain-node verifies the supplied password before accepting it. External MariaDB installations instead use `XCHAIN_NODE_EXTERNAL_DB_ROOT_PASSWORD` with the other `XCHAIN_NODE_EXTERNAL_DB_*` variables.

### Bundled MariaDB tuning

When xchain-node manages its own MariaDB container, these optional env vars override server defaults. They are applied as `mysqld` startup args at install time, so they **persist across a container recreate** (a `conf.d` file edited inside a running container does not). Each is unset by default so image defaults remain unchanged, except `XCHAIN_NODE_DB_BUFFER_POOL_SIZE`, which defaults to a quarter of the host RAM, at least `1G` and at most `16G` (a value that is not digits with an optional `K`, `M` or `G` suffix logs a warning and falls back to that default), and `XCHAIN_NODE_DB_MAX_CONNECTIONS`, which defaults to `1000`. Set them before `xchain-node install`.

| Variable | mysqld setting | When to set |
|---|---|---|
| `XCHAIN_NODE_DB_DATA_DIR` | datadir bind-mount (`-v <dir>:/var/lib/mysql`) | Pin the datadir to a fast NVMe mount instead of the Docker data-root |
| `XCHAIN_NODE_DB_BUFFER_POOL_SIZE` | `innodb-buffer-pool-size` (e.g. `16G`) | Hosts that need more (or less) than the RAM-derived default (25% of RAM, 1G to 16G); the stock 128 MB thrashes on multi-GB datasets |
| `XCHAIN_NODE_DB_MAX_CONNECTIONS` | `max-connections` (e.g. `300`) | Many connection pools against one DB (replicas, shared services) |
| `XCHAIN_NODE_DB_FLUSH_LOG_AT_TRX_COMMIT` | `innodb-flush-log-at-trx-commit` (e.g. `2`) | Replica/cache DBs where a 1-second crash window is acceptable for speed |

### Changing the buffer pool on a running node

`update` and `recreate` never rebuild the database container, so a new `XCHAIN_NODE_DB_BUFFER_POOL_SIZE` does not reach a node that is already installed. `db-pool-resize` does, changing nothing but that one server argument:

```bash
xchain-node db-pool-resize --size 8G --dry-run
xchain-node db-pool-resize --size 8G
```

The new container is built from the running one's own settings (same image, mounts, networks, env and arguments), not from the install defaults. It is created and compared before anything stops. The command then writes a private, fsynced recovery journal, stops the known writer containers configured for this database, waits for a clean MariaDB shutdown, keeps the old container as `<name>-pre-resize-<time>`, and starts the new one. If the new server is not ready in 10 minutes (`--ready-timeout-sec`), the old container is restored.

It refuses to run without a complete dump from `scripts/xchain-backup.sh`, no older than two hours by both its name and modification time, for every `XChain_` and `xchain_hub_` database (`--backup-dir`, `--backup-max-age-min`). The dump header must name the expected database, and a new dump cannot be less than half the size of its predecessor. It also refuses when the datadir is not a single bind mount, an endpoint setting cannot be preserved, the image tag or root password no longer match the running container, the host lacks free memory, or an unknown container on a shared network points at this database (the utxo-tracker, encoder and regtest miner are handed the database settings but never open it, so they are refused only if they hold a connection). The dumps do not cover the `mysql` and `xchain_node` databases.

A service that exits 1 when stopped counts as not stopped cleanly and aborts the run; after reading its log, `--accept-writer-exit-1` carries on. Start a real run as `setsid nohup xchain-node db-pool-resize --size 8G > pool-resize.log 2>&1 &`, because a Ctrl-C or a dropped session can cut a docker call short and roll the resize back.

The resize and the backup script share a maintenance lock and wait up to 15 minutes by default (`XCHAIN_DATABASE_MAINTENANCE_LOCK_WAIT_SECONDS`) before failing loudly. The lock needs util-linux `flock`: without it the backup warns and runs unlocked, and the resize does not run.

If the resize process or host dies, run the same command again as the same user: it finds the journal, restores the recorded old database and writers, and exits 1. Run it once more to apply the size. Until then `--dry-run` only reports the pending resize, and no command creates a database container. A `MANUAL` line names every database and writer still running or stopped; do not start either database container until that line is resolved because both use the same datadir.

## Autoheal (restart-on-unhealthy)

Every persistent service container carries a Docker healthcheck, but Docker itself takes no action on the `unhealthy` state (`--restart unless-stopped` only fires when the process exits). An alive-but-stalled service would otherwise stay wedged until an operator notices it in `docker ps`. `xchain-node autoheal` closes that loop: it restarts containers that have been continuously unhealthy past a grace window, for services opted in via `autoheal: true` in the healthcheck table (currently the decoder and indexer; the utxo-tracker is deliberately excluded because it halts on purpose rather than exiting, and a restart would just re-halt it; the encoder is deliberately excluded because its health probe reports utxo-tracker readiness (unreachable, halted, lagging or mempool not ready), which restarting the encoder cannot clear).

The command is one-shot and never prompts or daemonizes. Unattended remediation requires wiring it to a cron entry or systemd timer, e.g. `*/5 * * * * xchain_node autoheal`. By default, a container that an interrupted autoheal restart left stopped is escalated for an operator and is not started. A site that wants unattended recovery can opt in explicitly with `*/5 * * * * XCHAIN_NODE_AUTOHEAL_STOPPED_POLICY=resume xchain_node autoheal`; resume failures use the normal exponential cooldown and stop after three attempts. A deliberate stop is never undone under the default policy. Detection-to-restart latency is the timer interval plus the health retry budget plus the grace window. Use `--dry-run` to see restart candidates without acting, or `--resume-stopped` for one immediate operator-requested start attempt that bypasses the policy, backoff, and retry limit. Exit codes: `1` when a restart was attempted and failed, `2` when a container has survived two generic restarts without recovering, when an opted-in stopped-container recovery reaches its retry limit, or when an indexer passes its healthcheck after one restart but reports neither a post-restart commit nor readiness, `3` when an opted-in container could not be inspected for a reason other than being gone (Docker daemon down, socket permission, timeout), and `0` otherwise. The indexer progress case escalates without another restart. Escalation also logs a warning on stderr, so a systemd failure hook or cron mail can act even when stdout is discarded. It repeats on every pass until the container recovers.

| Variable | Default | What it controls |
|---|---|---|
| `XCHAIN_NODE_AUTOHEAL_STOPPED_POLICY` | `escalate` | What a later pass does when an earlier autoheal restart left a container stopped. `escalate` preserves the stopped container and exits `2`; `resume` opts into automatic start retries with exponential backoff and a limit of three attempts |
| `XCHAIN_NODE_AUTOHEAL_GRACE_MS` | `120000` | How long a container must be continuously unhealthy before a restart is considered |
| `XCHAIN_NODE_AUTOHEAL_COOLDOWN_MS` | `600000` | Base wait before autoheal restarts the same container again (anti-flap). The first retry waits this long; each further restart of a container that has not recovered doubles the wait, up to `XCHAIN_NODE_AUTOHEAL_COOLDOWN_CEILING_MS` (with defaults: 10m, 20m, 40m and so on, capped at 6h). The doubling resets once the container recovers |
| `XCHAIN_NODE_AUTOHEAL_COOLDOWN_CEILING_MS` | `21600000` | Upper bound on the doubled cooldown. A container that never recovers settles at one restart per ceiling; there is no attempt cap, and from the second unrecovered restart on every pass logs an "investigate" warning and exits `2` |
| `XCHAIN_NODE_AUTOHEAL_PROBATION_MS` | `150000` | How long after an autoheal restart a passing health probe counts as that restart's own artifact rather than recovery, so it does not reset the backoff. If you widen a service's start period with `XCHAIN_NODE_HEALTH_START_PERIOD_<SERVICE>`, widen this to match (start period plus interval times retries, plus margin) |
| `XCHAIN_NODE_AUTOHEAL_STATE_DIR` | `~/.xchain-node` | Where the state file (`autoheal-state.json`) lives: last restart times, unhealthy onsets and the per-container restart count that drives the backoff. Falls back to `XCHAIN_NODE_LOCK_DIR` when that is set, otherwise `~/.xchain-node` |

## Telemetry

`xchain-node` sends an anonymous usage ping (xchain-node + service versions, which services are running, basic OS/Docker info). Your **IP address is never sent or stored**: the receiver derives only a coarse country/region and an anonymous one-way network hash from the connection, then discards the IP. It contains **no** secrets, wallet data, addresses, or config. It is **on by default**, sent only on install/update and at most once per day otherwise, and never blocks a command.

Turn it off with any of: `--no-telemetry` on any command (sticks for future runs), `XCHAIN_NODE_NO_TELEMETRY=1`, or `"optOut": true` in `~/.xchain-node/telemetry.json`. Point at a different collector with `XCHAIN_NODE_TELEMETRY_URL`. Full details: [Privacy & Telemetry](https://github.com/XChain-Platform/xchain-documentation/blob/master/operations/telemetry.md).

## Scripts

| Command | Description |
|---|---|
| `npm test` | Unit tests (4,390 tests) |
| `npm run test:integration` | Integration tests (156 tests) |
| `npm run test:smoke` | Smoke tests (159 tests) |
| `npm run test:boundary` | Boundary condition tests (61 tests) |
| `npm run test:security` | Security tests (243 tests) |
| `npm run test:e2e` | End-to-end tests (58 tests) |
| `npm run test:fuzz` | Fuzz tests (265 tests) |
| `npm run test:chaos` | Chaos engineering tests (121 tests) |
| `npm run test:regression` | Regression tests (59 tests) |
| `npm run test:regression:p0` | Regression P0: critical gate (33 tests) |
| `npm run test:regression:p0p1` | Regression P0+P1: standard gate (52 tests) |
| `npm run test:mutation` | Mutation testing (Stryker Mutator) |
| `npm run test:all` | All tests (~5,208 tests; excludes security/boundary) |
| `npm run benchmark` | Performance benchmarks (5 scenarios) |
| `npm run benchmark:quick` | Quick benchmarks |

## Test Suite

| Type | Tests | Description |
|---|---|---|
| Unit | 1,084 | 37 files: config generation, Docker/module orchestration, database, credentials, bootstrap + signing, validator, telemetry, autoheal, discovery, go-live/skew guards, precheck, state, and CLI helpers |
| Integration | 87 | Config pipeline, Docker commands, module lifecycle (LevelDB), status queries, hub/explorer config, database setup, network management, multi-module orchestration |
| Smoke | 50 | Module imports, CLI registration, global options, constants/enums, config templates, config composition, Docker exports, parameter expansion, state init, Dockerfiles |
| Boundary | 57 | Config file parsing edge cases (values with `=`, base64, empty, blank lines), resolveArgs boundaries, filterCommandParameters, LevelDB key format |
| Security | 27 | Shell injection prevention (execFile), container ID validation, NODE_PREFIX validation, branch name validation, path traversal, database command safety, source code scanning |
| E2E | 57 | Install lifecycle, multi-coin, config overrides, precheck, update flow, reset, error handling, exec/logs |
| Fuzz | 95 | Port validation, resolveArgs, config parsing, command construction, env escaping, branch validation, filter params, container ID |
| Chaos | 121 | Download resilience, LevelDB resilience, config resilience, Docker resilience, git clone resilience, process resilience, network resilience |
| Regression | 58 | Three-tier suite: P0 critical (33), P1 high (18), P2 standard (7): argument parsing, config generation, Docker commands, security, lifecycle, state, E2E workflows |
| Performance | 5 scenarios | Config generation, filter params, config parsing scale, resolveArgs, naming helpers |
| Mutation | 2 configs | Full service and ConfigService-only pilot via Stryker Mutator |
| **Total** | **1,636+** | |

---

**Copyright &copy; 2025-2026 Dankest, LLC**

**Based on XChain Platform by Dankest, LLC &ndash; https://dankest.llc**

Licensed under the **GNU Affero General Public License v3.0** (AGPL-3.0-or-later)
with a commercial license available for proprietary use.

You may use, modify, and distribute this material under the terms of the License.
See [LICENSE](./LICENSE.md) and [NOTICE](./NOTICE.md) for full terms.
See the [licensing overview](https://docs.xchain.io/legal/LICENSING.html).
