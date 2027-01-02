# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.15] - 2027-01-02

### Changed

- Installs and updates now bring indexer 1.0.14 and explorer 1.0.14, which carry the January start blocks.

## [1.0.14] - 2026-12-30

### Added

- Mainnet indexers need a complete source of hub records, named in HUB_SEED_URLS, unless the node is a mainnet validator.

### Fixed

- A plain mainnet hub now starts with a generated API key and a capability file with every duty off.
- Installing again repairs a plain mainnet hub that was created without those settings.
- Litecoin and Dogecoin mainnet indexers receive the checkpoint validator list unless the operator sets one.
- Recreating a mainnet indexer keeps its HUB_SEED_URLS and no longer carries over a HUB_API_URL the configuration does not name.
- Every command that starts a mainnet indexer checks its hub source first.
- An address of the node itself, or a value that is no address, does not count as a hub source.
- A refused update leaves a running indexer in place, says not to trust its results and names the command that stops it.
- `update xchain-hub`, `update all` and `recreate xchain-hub` continue with a warning when the hub they replace cannot get the node settings agreed.
- Linking the CLI with npm no longer changes a tracked file, which made the next update refuse.

## [1.0.13] - 2026-12-28

### Fixed

- A HUB_API_URL set by the operator is kept and must also appear in HUB_SEED_URLS.

### Changed

- Sized the bundled MariaDB InnoDB buffer pool at a quarter of host RAM, between 1G and 16G, unless `XCHAIN_NODE_DB_BUFFER_POOL_SIZE` is set.

## [1.0.12] - 2026-12-23

### Changed

- Carry hub 1.0.12, which keeps row-root archive frames within the peer payload limit and settles stranded batches.

## [1.0.11] - 2026-12-22

### Changed

- Carry decoder 1.0.11, which polls the mempool every five seconds.

## [1.0.10] - 2026-12-22

### Changed

- Carry the 1.0.10 components with earlier mainnet anchor row-root activation heights.

## [1.0.9] - 2026-12-21

### Added

- Regtest rails arm row-root anchors.

### Changed

- Mainnet validator seeds default to each validator's published port.

## [1.0.8] - 2026-12-20

### Changed

- The release manifest pins xchain-sync v1.0.8, which restores missing public keys on caught-up replicas and fails closed on lookup errors.

## [1.0.7] - 2026-12-19

### Changed

- The release manifest pins xchain-sync v1.0.7, which ships newly revealed public keys to caught-up replicas.

## [1.0.6] - 2026-12-19

### Changed

- Back up and scope external hub checkpoint resets before rebuilding validator state.

### Fixed

- Preserve reset failures and report validator checkpoint recovery details.

## [1.0.5] - 2026-12-17

### Fixed

- A hub validator-state reset names its verified backup before any destructive work and reports the files it moved when a later step fails.
- Hub checkpoint resets support host-native MariaDB, create a verified backup of every cleared table, and can scope indexer mirrors by chain and network.

## [1.0.4] - 2026-12-15

### Added

- The hub checkpoint reset takes an opt-in validator-state reset that backs up first and refuses unarchived published rewards.

### Changed

- The vendored coin files carry the BTC 980,200 and DOGE 6,498,500 mainnet genesis and its hashes.
- The consensus identity pin covers the moved genesis coin files.

### Fixed

- The hub checkpoint reset counts rows in the hub database, so a validator-state reset no longer fails before its wipe.

## [1.0.3] - 2026-12-14

### Added

- Validator setup provisions a dedicated BTC publisher signer with its own env file.

### Changed

- Host indexer origin URLs and keys stay on their own network.
- The attest mirror LTC and DOGE indexers receive the BTC indexer endpoint.
- Release pull requests pass the release branch as the sibling ref.

### Fixed

- The unit tier refuses a real docker binary and names the calling project.

## [1.0.2] - 2026-12-10

### Security

- Bootstrap archives use a unique signed manifest, keep verified bytes through restore, and derive database height and halt state from the shipped MariaDB dump.
- Validator stake plans, including dry runs, validate SDK KEY_PROOF support and local proof signing before broadcast.
- Backup retention accepts only decimal values from 1 through 99999 before any local or remote side effect.
- Installer-created keyless hubs and regtest miners bind HTTP APIs to loopback, while keyed and explicitly configured services keep operator-selected bindings.

### Fixed

- Checkpoint reset reports ordered rebuild progress and preserves restart failures even when the final status refresh also fails.
- The deployment drift guard accepts live-network checkpoint confirmation depths above the default while retaining validation for invalid settings.
- Bootstrap tip guards probe ambiguous version 1 nodes for the required catching-up capability and fail closed when it cannot be established.

## [1.0.1] - 2026-12-06

### Changed

- The node depends on xchain-sdk 1.0.1.
- The release manifest pins xchain-sdk, xchain-e2e-test, xchain-indexer, xchain-encoder and xchain-documentation at v1.0.1 and every other component at v1.0.0.

## [1.0.0] - 2026-12-05

### Added
- Managed hubs receive the hub feed key and their capability snapshot settings.
- The hub failover stack adds the explorer with its checkpoint database and hub API key.
- Release manifests and tags are signed and bound to the requested release.

### Changed
- The indexer health check follows its readiness probe with a longer start period.
- The default indexer block processing timeout is raised.
- The free-key check expects the armed mainnet stake key reuse gate.

### Fixed
- Restore refuses a dump with no table definitions and stays inside the database it names.
- A backup fails when the database listing cannot log in.
- Failover indexer and hub configuration keys are corrected.

### Security
- Bootstrap archives are verified and read from one private staged copy, and the decoder bootstrap mount is read-only.
- Health check API keys are passed on stdin instead of the command line.
- Mainnet hubs without a key are refused.
- Validator spends are bounded, and recovery and backup operations are hardened.
- The node signs its STAKE KEY_PROOF with its own signing key, and STAKE and DELEGATE require this proof.
- Validator staking refuses an SDK that cannot carry the required KEY_PROOF.
- A signing key held by another address is never reported as this validator's own stake.

## [0.28.2] - 2026-11-25

### Fixed
- Scoped reset hub-checkpoints to the caller's own stack on a shared host.
- Refused bad restore-dump arguments early and kept the database error and state when a restore fails.
- Kept the autoheal indexer restart count until a commit after the restart.
- Read the capability version from the target container.

## [0.28.1] - 2026-11-22

### Added
- Added restore-dump to restore an xchain-backup dump into one decoder or indexer database.

## [0.28.0] - 2026-11-22

### Added
- Added federation-wide hub checkpoint and capability-row rebuilds for coordinated recovery.

### Changed
- Gave testnet indexers a ten-minute health stall grace while preserving operator overrides.
- Passed TRUST_PROXY through to the sync container and the new regtest activation variables through to regtest indexers.

### Fixed
- Allowed targeted indexer and decoder repairs to continue when a hub refuses its configuration push.
- Hardened bootstrap archive checks, sidecar credential migration, command locks and republish ledgers.

### Security
- Updated bitcoinjs-lib and vulnerable dependencies, including axios, follow-redirects, semver, hono, qs, serialize-javascript and minimatch.

### Changed
- The testnet indexer now waits 10 minutes before its health check reports a stall, and `INDEXER_HEALTH_STALL_GRACE_MS` on the host overrides it on any network.

## [0.27.0] - 2026-11-01

### Added
- Added coordinated hub checkpoint reset, and reset can now run on a named MariaDB container without the hub push.

### Changed
- Reset can use a root password variable or the stack's own database logins, and moved service ports are now persisted.

### Fixed
- Lifecycle commands now exit non-zero when the in-container command fails or matches nothing, and read-only commands no longer install or restart the hub.
- A hub answer carrying an error now counts as a failed config push, and the push is capped at three minutes.
- A failed reset database step is reported with the services left down, and the command lock file is published whole.
- Autoheal now restarts only running containers, backs off repeated restarts, and keeps going when a container vanishes mid-pass.
- The bootstrap health gate now ignores halts an operator has cleared and counts a sync halt held only in sync state.
- Module, explorer and config sidecar handling and the command lock were corrected, and status reports more accurately.

### Fixed
- Kept bootstrap publisher capture logs on its configured temporary work volume.
- Published the command lock file complete so a contender never reclaims a live creator's empty lock.
- Made clear-reorg-halt name an unknown chain or network instead of reporting no decoder container installed.
- Made a reset whose database step fails after the stop report the failure and name the services it left down.
- Stamped each autoheal restart when it finishes so the cooldown and recovery probation no longer start early.
- Made a stop, start or other service command reject an unknown chain or network instead of acting on the shared explorer.
- Capped the hub config push at three minutes of wall time so a hung hub no longer holds the command lock for an hour.
- Made a hub config push that the hub answers with an error count as failed instead of delivered.
- Stopped the read-only ps, tail, logs and monitor commands from installing the hub and restarting one the operator stopped.
- Made exec exit non-zero with a short reason when the in-container command fails or matches no installed service.
- Made start, stop and restart exit non-zero when they match no installed service.
- Kept the shared explorer out of a start, stop, restart or uninstall scoped to one chain.

## [0.26.3] - 2026-10-23

### Changed
- The release manifest pins xchain-indexer v0.26.3, which re-pins six LTC testnet gate heights.

## [0.26.2] - 2026-10-21

### Changed
- Released with the testnet arming patch; this component carries no code change.

## [0.26.1] - 2026-10-21

### Added
- Ran the audit workflow jobs through a new audit gate script.

### Fixed
- Removed an explicitly named shared service on uninstall while keeping bulk teardown safeguards.
- Defaulted the regtest oracle epoch so a bare validator init no longer leaves it unset.
- Raised follow-redirects to its patched release for two new advisories.

## [0.26.0] - 2026-10-20

### Changed
- Refused stuck proof waits at the bootstrap gate.
- Tightened the external database host and port checks.
- Turned off the scheduled attest-mirror run.

### Fixed
- Fixed the halt marker reads.

## [0.25.0] - 2026-10-18

### Changed
- Raised the provisioned MariaDB image to the 11 line.
- Split the config path and naming helpers into their own modules.
- Clarified the train activation halt stall comments and added tests for its stall handling and for service restarts.

## [0.24.0] - 2026-10-17

### Added
- Scoped module database and user names to a non-default node prefix and proved the scope end to end.
- Showed NOT READY in the process list from the indexer and decoder readiness verdicts.

### Changed
- Defaulted the bundled MariaDB buffer pool to 1G and kept it overridable.
- Refused cross-major release downgrades and decoder or indexer setups that would share the default external database name.

### Fixed
- Built and signed the DOGE signer's reveal before broadcasting its commit, and kept the signed reveal when only its broadcast fails.
- Classified containers by name only and preserved unreadable command locks.

### Security
- Replaced vulnerable Bitcoin signing dependencies and bumped js-yaml and brace-expansion.

### Changed
- Started the bundled MariaDB with a 1G InnoDB buffer pool by default, settable with `XCHAIN_NODE_DB_BUFFER_POOL_SIZE`.

## [0.23.3] - 2026-10-22

### Changed
- Pinned the v0.23.3 base-image and Brotli-guard patch train in the release manifest.

## [0.23.0] - 2026-10-11

### Added
- Added co-located indexer URLs to the hub config and honored per-coin hub seed and route settings.
- Added an isolated bootstrap restore rehearsal and recovery of shared containers after a redeploy.
- Recognized the UNARMED go-live sentinels in the release guards.

### Changed
- Applied container limits and resource overrides consistently at creation.
- Made update all continue past a guard refusal and failed closed when the latest release lookup errors.

### Fixed
- Guarded coin node and datadir bind mount sources against drift.
- Preserved the container environment on recreate and blocked stake teardown on a sleeping source address.
- Dropped the encoder from autoheal because a restart cannot clear a tracker halt.

## [0.22.7] - 2026-10-06

### Changed
- Pinned the v0.22.7 hub tag in the release manifest for the paged, backed-off peer catch-up fix.

### Security
- Raised the MCP SDK to 1.31.0 or later to clear advisory GHSA-6qxp-vccf-f47h.

## [0.22.6] - 2026-10-06

### Changed
- Pinned xchain-hub at v0.22.6 in the release manifest for the single-flight, read-bounded peer catch-up and price round catch-up fixes.
- Moved the generated DOGE signer's environment reads into the node config with no change in behavior.

## [0.22.5] - 2026-10-06

### Changed
- Pinned the v0.22.5 hub tag in the release manifest for the signer-set peer catch-up fix.

### Security
- Moved proxy-addr to 2.0.8 for the IPv4-mapped IPv6 trust subnet advisory GHSA-jqcg-44mw-7w3h.

## [0.22.4] - 2026-10-05

### Changed
- Pinned the v0.22.4 hub, indexer, explorer, sync and sdk tags in the release manifest for the price landing and batch gap fixes.

## [0.22.3] - 2026-10-04

### Fixed
- A per-coin HUB_SEED_URLS now suppresses the default HUB_API_URL in generated indexer config.

## [0.22.2] - 2026-10-04

### Changed
- Pinned xchain-hub v0.22.2 in the release manifest for the peer catch-up fallback.

## [0.22.1] - 2026-10-04

### Changed
- Pinned xchain-hub v0.22.1 in the release manifest for the peer catch-up fix.

## [0.22.0] - 2026-10-04

### Added
- Added a two-hub regtest venue for indexer failover drills.

### Changed
- Configured HUB_SEED_URLS and HUB_FEED_API_KEY for indexers, explorers, and managed hubs.
- Limited feed credentials to failover clients and gated the failover venue on indexer readiness.

## [0.21.3] - 2026-10-03

### Added
- Published the hub peer port in validator mode.
- Added an optional litecoin rail stack and admission-armed list share rail legs.

### Changed
- Validated the running indexer's migration status before service use.

### Fixed
- Used regtest namespaces and the correct encoder URL in validator links.
- Started module containers under an init process and bounded health-check requests.

## [0.21.2] - 2026-10-02

### Fixed

- The release manifest pins xchain-indexer v0.21.2, which labels a shared list with the chain serving the token policy read.

## [0.21.1] - 2026-10-01

### Added
- Published the hub peer port in validator mode.
- Added an optional litecoin rail stack and admission-armed list share rail legs.

### Changed
- Validated the running indexer's migration status before service use.

### Fixed
- Used regtest namespaces and the correct encoder URL in validator links.
- Started module containers under an init process and bounded health-check requests.

## [0.21.0] - 2026-09-29

### Added
- Published the hub peer port in validator mode.

### Changed
- Validated the running indexer's migration status before service use.
- Passed the anchor fold arming variable to the regtest indexer and hub.

### Fixed
- Used regtest namespaces and the correct encoder URL in validator links.
- Started module containers under an init process and bounded health-check requests.

## [0.20.1] - 2026-09-23

### Fixed
- Preserved branch-based installs, surfaced update and drain failures, and aligned service shutdown timeouts with the node stop budget.


## [0.20.0] - 2026-09-17

### Added
- `XC_MIRROR_ADMISSION_ACTIVATION` passes through to the hub and regtest indexer containers.

### Changed
- Nightly Litecoin and Dogecoin jobs provision validator configuration, API access, database headroom, and a Bitcoin gas rail.

### Fixed
- Confirmation overrides pass through to the hub for nightly bridged-gas finalization.
- Litecoin and Dogecoin indexers receive the Bitcoin indexer URL needed for bridge escrow proofs.
- Bootstrap restores resolve the signing public key from its relocated configuration path.
- Migration preflight accepts the v0.19.0 and later `db/migration` CLI layout.
- Coverage checks derive sibling requirements from the repository roster.

## [0.19.1] - 2026-09-16

### Fixed
- The pinned bootstrap signing public key is resolved from `src/config/` again, so a signed-bootstrap restore verifies instead of refusing as unsigned and syncing from genesis.
- The release manifest repins `xchain-sync` to v0.19.1 (its SQL-directory boot fix); every other component keeps its v0.19.0 pin and the armed activation heights are unchanged.

## [0.19.0] - 2026-09-16

### Added
- Major train carrier: the release manifest pins the v0.19.0 component set (eleven components move, xchain-contracts keeps v0.17.0) and arms the platform-train boundary at testnet BTC 152787 (`trainActivation`, rule set 0.19.0, classification major); mainnet stays at the sentinel.
- A regression test proves the bridge schema migration needs no source change.

### Changed
- Bumped the `@dankest-llc/xchain-sdk` dependency from 0.11.1 to 0.18.0.
- Restructured under the platform code-structure standard (feature directories, snake_case files, split test suites, restored comments); consensus identity byte-identical and pinned.

### Fixed
- The advisory remote-version check no longer aborts a deploy when it is unreachable, and the price fence is cleared on an older hub.
- `buildAndUp` refuses a bitcoin indexer or a validator-mode hub on a roll-call-armed network with no Dogecoin read (`DOGE_INDEXER_API_URL` or `DOGE_INDEXER_URL`), naming the armed height and the close it must prove, downgradable with `XCHAIN_NODE_ALLOW_NO_DOGE_READ=1`; `ps` now shows a stalled indexer or a halted tracker beside the decoder's halt instead of reporting three healthy rows.
- The e2e-test container receives the hub API key on a keyed (validator-mode) host, so its `getallconfigs` credential discovery no longer 401s.

## [0.18.0] - 2026-09-11

### Fixed
- The generated `NODE_URL` is now the coin node's container name instead of the shared `node` alias, which resolved to the bitcoin node from the indexer and hub containers and answered a dogecoin or litecoin stack's RPC credentials with 401.
- `validator stake` names the missing gas token and points at the venue's gas-token bootstrap instead of surfacing a raw 404 from the explorer token lookup.
- The hub price-ingest fence is cleared per network now the schema carries the column, and an unreadable migration table count is refused instead of being read as an empty database.
- Module image builds refuse to run without Docker BuildKit and say so, instead of failing mid-install on the legacy builder.

## [0.17.0] - 2026-09-10

### Added
- `XCHAIN_NODE_MODULE_STOP_TIMEOUT_SECONDS_<SERVICE>` overrides the SIGTERM budget a service container gets before docker kills it; the decoder and utxo-tracker default to 120 seconds, every other service to 30, and the budget is stamped on the container as its own stop timeout.
- `XCHAIN_NODE_STOP_TIMEOUT_SECONDS` sets the flush budget a coin node daemon gets before docker kills it on update and as the container's own stop timeout; the update prints how long the daemon took to stop and warns when it ran out of budget and was killed.
- `ps` marks a decoder or tracker whose coin node is not answering as NODE UNREACHABLE, with how long it has been since the node last answered, separately from WAITING FOR NODE.
- A hub deploy says which validator mode it resolved and where the answer came from.

### Changed
- `install all` creates the coin node before the services that poll it, so a slow host no longer runs a decoder for hours against a node that does not exist yet.
- The go-live gate reads un-armed sentinels in mainnet activation positions rather than substring-matching a single instant, so a real armed flag day is no longer read as a placeholder.

### Fixed
- `update`, `recreate`, `uninstall` and `stop` send a service container SIGTERM with its budget and report a clean stop or a kill, instead of `docker kill` or docker's bare ten-second stop.
- `LEVELDB_CACHE_BYTES` and `LEVELDB_WRITE_BUFFER_BYTES` exported on the host are now forwarded into the utxo-tracker container instead of being silently dropped.
- A bootstrap restore now removes `latest.tgz` and its `.sig` from the bootstrap volume once the restore succeeds or is refused for a behind node, instead of leaving a multi-gigabyte archive on disk forever; a failed restore still keeps it for diagnosis.
- A crash-looping hub no longer blocks the precheck of the command that would repair it.
- `reset` refuses to clear a price fence that belongs to another network.
- A standalone hub is given its network and a BTC indexer to read, so it boots with the config its gates need.
- Every hub-sync watermark grace, the call and anchor-attest ones included, rides the regtest pass-through, so an armed regtest venue no longer holds every block behind a frozen mirror.
- A regtest chain-node reset purges the hub's cross-chain relic rows left behind by the dead chain.
- The validator precheck probes what a host resolves as its capability set against what the indexer answers.
- The Bitcoin testnet chain subdirectory is `testnet4`; Dogecoin stays on `testnet3`.

## [0.16.3] - 2026-09-09

### Changed
- Patch train carrier: the release manifest moves xchain-hub to 0.16.3 (structured round_lost records at every silent oracle round exit, a catch-up sweep wire may spend the change of a wire the same pass sent, and the pushed-tip block-gap line is info); xchain-indexer keeps 0.16.1 and every other component keeps its v0.16.0 or v0.15.0 tag.

## [0.16.2] - 2026-09-09

### Changed
- Patch train carrier: the release manifest moves xchain-hub to 0.16.2 (the hub image installs the llm attestation provider's CLI, without which a validator on the spawn transport answers every llm request with a provider error); xchain-indexer keeps 0.16.1 and every other component keeps its v0.16.0 or v0.15.0 tag.

## [0.16.1] - 2026-09-09

### Changed
- Patch train carrier: the release manifest moves xchain-indexer to 0.16.1 (the anchor row writer fix that let a from-genesis DOGE testnet sync stop at the first legacy anchor); every other component keeps its v0.16.0 or v0.15.0 tag.

## [0.16.0] - 2026-09-08

### Added
- `reset node`/`reset all` on regtest also purges the hub's cross-chain match, call and capability-snapshot rows for the network (leg-scoped for a non-Bitcoin chain), so a re-genesised chain does not hand every fresh indexer matches from the dead one.
- `EXPLORER_BATCH_RATE_LIMIT_RPM` passes through to the explorer like the other eight rate-limit knobs, so a deployment can size the batch balance route's limit from its host env.
- Bootstrap archives carry their end height (a `bootstrap.json` member leading the wrapper), and a fresh install compares it with the coin node's tip before restoring: a node still below the archive is reported as WAITING FOR NODE when the service waits it out, and the restore is refused for a service image that would read the lower tip as a reorg.
- `ps` marks a decoder or tracker that is waiting out a coin node in initial block download as WAITING FOR NODE and explains it under the table.
- `validator status` says that the `full_node` tier is not active on the network yet, instead of leaving an unearnable capability implied.
- Every utxo-tracker container gets a memory limit derived from the host and the number of trackers sharing it, so several chains on one host no longer oversubscribe it; `XCHAIN_NODE_MODULE_MEMORY_MB_<SERVICE>` sets an explicit limit for any service (0 disables).
- `clear-reorg-halt <chain> <network> --reason "..."` clears a decoder's durable REORG_HALT marker after the decoder verifies its database is intact, recording the reason.
- `ps` marks a running decoder that carries a REORG_HALT marker and prints the recovery under the table.
- The bootstrap health gate treats a halt cleared through `clear-reorg-halt` as no longer disqualifying.
- A regtest venue can arm ROLLCALL gates on its indexer and hub containers through `XC_ROLLCALL_GATES_REGTEST_ACTIVATION`, separately from the roll-call rail.
- `update` moves the CLI itself to the target release first (signed tag verified against the shipped release key, checkout, `npm install`, re-run on the new code); `XCHAIN_NODE_NO_SELF_UPDATE=1` updates the services only.
- Every command prints a one-line notice when a newer release than the CLI exists, cached for an hour.
- The node records whether it is on a release or a branch (`data/install-target.json`) at every install and update.

### Fixed
- `install xchain-hub` on a fresh box stages the hub from the release manifest: a no-ref install pins it to the latest release instead of cloning master, and `install vX.Y.Z xchain-hub` works on a train in which the hub did not move (v0.15.1 pins hub v0.15.0) instead of failing on a hub tag that does not exist.

### Changed
- `xchain-node update all` with no ref moves a release node to the latest published release, fully pinned, instead of failing on the detached checkout; a branch node stays on its branch and says so.
- On a validator, `update all` re-runs the additive validator config repair before rebuilding the hub, so re-running `validator init` by hand after an upgrade is no longer needed.
- `update all` now includes the hub and the sync client, hub first, leaves a coin node that already runs the pinned daemon version untouched, and no longer tries to install a coin daemon for a chain that is not installed (it skips absent services and reports them on one line).
- `update` no longer requires a service argument; `xchain-node update` alone means `update all`.

## [0.15.5] - 2026-09-08

### Changed
- The pinned component set moves the indexer to 0.15.5, which brings the testnet activation of order-independent chunked DEPLOY assembly forward to 2026-09-08T12:00:00Z.

## [0.15.4] - 2026-09-08

### Changed
- The pinned component set moves the encoder to 0.15.4: every output it authors on Dogecoin floors at the 0.01 DOGE soft dust limit, so P2SH funding legs relay at any fee rate and validator PRICE and ATTEST wires confirm again.

## [0.15.3] - 2026-09-08

### Changed
- The pinned component set moves the indexer, the sync client, the SDK and the explorer to 0.15.3: a chunked contract deploys exactly once whatever order its pieces confirm in (active on testnet from 2026-09-10 00:00 UTC), and the indexer answers which oracle rounds already ride a valid price batch.

## [0.15.2] - 2026-09-07

### Changed
- The pinned component set moves the hub, the explorer and the sync client to 0.15.2: the hourly attestation batch publishes from every validator, the explorer custom-content frame stops growing, and a sync replica repairs a lookup hole below its cursor.

## [0.15.1] - 2026-09-07

### Changed
- The pinned component set moves the explorer and the SDK to 0.15.1, which serve a coin whose indexed tip is behind with a freshness marker instead of refusing the read.

## [0.15.0] - 2026-09-07

### Added
- The indexer's hub mirror is armed on regtest, and the attest response, roll-call rail and oracle batch landing-reserve knobs pass through to the hub and indexer.
- A private explorer can set its own serving limits.
- A reindex forces a bootstrap republish.
- The tracker volume is snapshotted by hardlink and an encoder maintenance window is declared around it.
- `ENCODER_TRUST_PROXY`, `ENCODER_RATE_LIMIT_RPM`, and five explorer per-route rate-limit knobs now pass through from the host env, so a container recreate no longer drops them.

### Fixed
- A chain daemon is stopped gracefully on update and its release tree is staged before the swap.
- `validator init` no longer mints a hub API key on a re-run, and the CLI sends the key it generated when it pushes config to the hub.
- `HUB_RATE_LIMIT_EXEMPT_LOCAL` passes through to the hub container.
- The hub consensus-env guard derives its key list per network.
- Reset resolves the datadir from the container bind mount and fails closed instead of skipping the chain wipe.
- An explicitly injected null validator settings object is honoured.
- The regtest block-assembly fee floor is lowered beside the relay floor.
- The mainnet federation oracle epoch defaults to its ruled past instant.

### Activation
- The ATTEST response mirror activates on Bitcoin testnet at block 151324 and on regtest from genesis. Mainnet is unratified and the legacy on-chain response path runs there byte for byte.
- ROLLCALL activates on Bitcoin testnet at block 151200, which the chain has already passed, so it is live from the moment a node updates. Mainnet is unratified.
- Both change state derived from existing bytes on testnet, so an updated node and one still on 0.14.0 judge a mirrored response differently once one lands. Update every indexer and hub together.

## [0.14.0] - 2026-09-02

### Fixed
- `install <ref> xchain-hub` no longer fails with HTTP 401 on a host provisioned by the runbook: the CLI now sends the hub API key that `validator init` generated.
- The checkpoint config block ships `hub_url` beside `self_sync`, so a fresh install resolves its checkpoint peer.
- Checkpoint self-sync resolves once per push, so every installed coin gets a checkpoint block instead of only the first.
- `xchain-node rollback` prints the recovery path and exits 1 rather than hanging in the precheck.

### Activation
- This train carries a consensus change in the indexer and hub: attestation responsible-set widening activates on Bitcoin testnet at block 150780 and on regtest from genesis, and is inert on mainnet. Update every indexer and hub before that height; a node left on an older build will judge attestation responses differently once a widened one lands.

## [0.12.3] - 2026-09-01

### Fixed
- `validator stake` and `validator unstake` state both clocks: when the stake leaves the active set, and when the escrowed XCHAIN is spendable after the staking cooldown. The old text promised the money back at the activation delay, which is a week early on Bitcoin.
- Both delays are read per chain from the coin registry rather than hardcoded, so Litecoin and Dogecoin print their own values.
- Pinned hub 0.12.3, which tells a peer it is not in the signer set instead of reporting an invalid signature.

## [0.12.2] - 2026-09-01

### Added
- `validator stake` and `validator unstake` mint, stake and withdraw against the public network, so an operator can join before installing any stack.
- `validator init` builds the stake and publisher wallets and prints the two addresses to fund.

### Fixed
- An unrecognised service name is refused with the list of valid ones, instead of silently expanding to every service on every coin and network.
- A coin image builds from a context that holds its Dockerfile, and never writes live credentials into the tracked config template.
- A mutating command waits out a busy lock instead of losing the run, and a locked bootstrap create is retried by the publisher.
- The next step printed after `validator init` names the release rather than a branch.

## [0.12.1] - 2026-08-31

### Fixed
- Pinned indexer 0.12.1, which judges a reward whose anchor was attested before a restart on the anchor bytes as written; every other component is unchanged from 0.12.0.

## [0.12.0] - 2026-08-30

### Added
- An indexer joins its sibling coin networks when its container is created, so cross-chain reads survive a recreate.

### Fixed
- The MariaDB connector moves to 3.5.3, closing three high-severity advisories against the pinned 3.5.2.
- A synchronous throw exits loudly, the way a rejection already did.
- Validator initialization generates the hub API key.
- Indexer and decoder accounts are granted the replication-status privilege.
- A failed hub config push reports its cause.
- Module operations and database setup state their real failure modes.

### Changed
- Price batches are version 0, and the per-round wire is retired.
- Log history is kept long enough to investigate with, and the log shim is configurable.

## [0.11.0] - 2026-08-26

### Added
- Install and update end with a bootstrap restore summary, so a restore that did not happen is stated rather than left as one warning mid-log.
- `XCHAIN_NODE_FORCE_BOOTSTRAP=1` restores a published bootstrap over an already-populated service, for when the install that would have taken it failed.

### Changed
- The release manifest pins the v0.11.0 component set.

### Fixed
- The migration precondition refusal only prints a scoped migrate command when the running build is confirmed to support one, and otherwise names every migration an unscoped run would apply.
- `reset xchain-decoder` now refuses while an indexer is installed and names the `--with-indexer` joint form, because resetting one half of the pair leaves the other unable to commit blocks.
- The bitcoind mirror retry now answers the address-list form Node asks for, so the retry actually dials instead of failing immediately on every supported Node version.
- A bitcoind tarball already present at the download path is used and verified against the pinned hash rather than overwritten, so the manual workaround the failure message describes now works.
- The bootstrap restore summary is printed even when the install fails partway, which is when it matters most.
- A published bootstrap older than a week is called out during the download, since a snapshot that has aged past the chain can leave a service unable to continue from it.
- A failed bitcoind download now retries against the site's other mirror addresses, so one mirror serving a broken certificate chain no longer blocks the install.
- Download failures name the URL, the mirror and the cause instead of a generic message.
- Module clones now use public HTTPS URLs, so installs work without a GitHub SSH key.
- Downloading a coin node now creates the crypto-nodes directory first, fixing installs pointed at a fresh custom volume.
- Bootstrap auto-restore downloads now recover a root-owned destination directory instead of failing with a permission error.
- The explorer install health wait now allows about two minutes of container warm-up instead of ten seconds.

## [0.10.0] - 2026-08-22

### Added
- Pinned installs verify downloaded release artifacts against the pinned signing key.
- The explorer can run a self-synced checkpoint mirror, with the database grants it needs, so a deployment with no colocated hub schema can still serve the checkpoint, proof and cross-chain routes.
- A module update is refused when its source asserts a gated migration that has not been applied.

### Changed
- The release manifest pins every module the installer clones. The 0.10.0 set is twelve; the 0.9.0 manifest carried eight, so a pinned install of that train still cloned four modules at their default branch.

### Fixed
- A bootstrap source that reports no lag, or a negative lag, is refused with a reason instead of being read as healthy.
- Autoheal no longer restarts a container an operator deliberately stopped.
- The hub database account is rotated when the hub is recreated, and the headless config prompt is guarded.
- Uninstall keeps a shared service that is still serving another coin.
- Install returns only once the explorer is actually serving the new coins, and fails when the explorer never starts serving them.
- Install tells the shared services about coins the same run just created.
- The explorer installs on a stack that has no coins yet.
- The hub and explorer are staged at the ref the command named.
- A migration precondition reads its skip flag by name.
- The block-fetch desync record renders field by field instead of as an object placeholder.

### Security
- Raised the brace-expansion and js-yaml dependency floors and the advisory guards that pin them.

## [0.9.0] - 2026-08-14

First release of the XChain Platform release train. Every component in the train
now shares one platform version, so "XChain 0.9.0" names an exact, reproducible
set of software rather than a rough era.

### Changed
- Adopted the platform version stream. This component moves from `0.0.26` to
  `0.9.0`. **The number is lower but the release is newer**: the platform stream
  starts at 0.9.0 for the testnet series, and 1.0.0 is reserved for mainnet.

<!-- ------------------------------------------------------------------------
     Versions BELOW this line are this component's own legacy stream, from
     before the release train. They are kept for history and are NOT comparable
     to the platform versions above: a higher legacy number is an older release.
     ------------------------------------------------------------------------ -->

## [0.0.26] - 2026-08-13

### Fixed
- Coin-node images now bake in an RPC healthcheck, so a wedged-but-alive daemon no longer reads as cleanly running.
- MariaDB now carries a Docker healthcheck for restart resilience.
- The command lock now covers all provisioning commands, external DB ports are validated on every branch, reset validates its inputs and fails loud, and the healthcheck start-period is bootstrap-aware.

### Added
- `install` and `update` now accept a version like `v0.9.0` in the existing ref slot, installing that release's exact pinned component set.
- `install` with no ref now resolves the latest published release instead of requiring a branch name.
- A release manifest (`src/release-manifest.json`) records each release's component tags and commits, and every clone is verified against the pinned commit.
- Keyless hub deploys now declare `HUB_ALLOW_UNAUTHENTICATED=true` (never on mainnet), which the hub requires before it will boot with an unauthenticated write surface.
- `HUB_API_KEY` now passes through from the host env to shared-service configs (sync, explorer) so their hub clients can authenticate against the keyed sensitive-read tier.
- Accepted MariaDB root passwords now persist to a local credentials file and are read back, ping-verified, as a non-interactive fallback when the DB container carries no root password env var.

### Fixed
- Bundled libraries are no longer staged from the remote's default branch; they follow the release manifest, or inherit the ref of the service they are compiled into.
- Non-interactive runs now fail fast with an actionable error instead of hanging forever on the root-password prompt when stdin is not a TTY.
- The regtest miner's Docker healthcheck now probes over JSON-RPC instead of HTTP GET, since the miner has no GET status route and every probe used to fail.

## [0.0.25] - 2026-07-16

### Fixed
- ConfigService now mirrors the resolved indexer DB password onto the hub DB password setting, including its static default, so it is never left undefined.
- BootstrapService now pins the signature fetch to the archive's final redirected URL, with a fallback filename if that lookup misses.

## [0.0.23] - 2026-06-20

### Added
- Added `.env.example`, a configuration template listing the environment variables `xchain-node` reads, with safe defaults and inline comments.

### Changed
- Renamed `INDEXER_HOST` to `INDEXER_URL` to follow the platform's `<SERVICE>_URL` naming convention; behavior unchanged.
- Pinned the `mariadb` dependency to an exact version so every install resolves an identical dependency tree.
- Renamed the regtest encoder rate-limit setting to follow the platform's per-service naming convention.
- Widened the `mariadb` driver version range to match the rest of the platform; no source changes.

### Fixed
- `HubConnector` now records each failed endpoint's URL and error code so callers can diagnose which endpoints were tried.
- `HubConnector` now surfaces a hub with a dead DB pool as degraded-but-reachable instead of treating it as crashed.
- `HubConnector` now remembers the last responding endpoint and starts each call there, avoiding a timeout penalty on a degraded first endpoint.

### Security
- Moved MariaDB client password arguments off the command line and onto an environment variable, so passwords are no longer visible in the process list.
- Added archive member validation before extraction, and signed bootstrap archives with a verified signature check on restore.
- Added checksum verification for the Bitcoin Core download before extraction, matching existing verification for the other chains.
- Moved generated node RPC credentials into a separate, git-ignored local sidecar file instead of the main config file.

## [0.0.22] - 2026-05-30

### Fixed
- Managed containers now restart automatically after a host reboot or Docker daemon restart.

## [0.0.21] - 2026-05-29

### Security
- Pinned a dev-tooling dependency to remediate two known vulnerabilities; no runtime impact.

## [0.0.20] - 2026-05-29

### Changed
- Committed the dependency lockfile to the repo so every install resolves the exact tested dependency tree.

## [0.0.19] - 2026-05-29

### Changed
- Read-only commands now skip an unnecessary hub sync round-trip to avoid a multi-second delay.

## [0.0.18] - 2026-05-28

### Security
- Raised the minimum `axios` version to close off a credential-injection vulnerability in older releases.

## [0.0.17] - 2026-05-28

### Security
- Pinned the `qs` dependency to remediate a denial-of-service vulnerability.

## [0.0.16] - 2026-05-28

### Added
- Bootstrap restore is now resumable, reusing an already-extracted archive and skipping re-verification on a re-run.

### Fixed
- Bootstrap restore now opens its database connection pool before the container lookup, so it works outside the interactive CLI path.
- Bootstrap restore now distinguishes an uninitialized database pool from a missing container row in its error messages.

## [0.0.15] - 2026-04-06

### Changed
- Moved the coverage badge to its own line in the README for cleaner formatting.

## [0.0.14] - 2026-04-06

### Added
- Added a regression test suite with priority-tiered coverage across parsing, configuration, Docker commands, security boundaries, and service lifecycle.
- Added npm scripts to run the full regression suite or just its highest-priority tiers.
- Wired the regression suite into the full test pipeline.

### Changed
- Rewrote the README from a minimal stub into a full repo README with quick start, scripts table, and test suite documentation.

## [0.0.13] - 2026-04-06

### Added
- Added mutation testing infrastructure using StrykerJS.
- Added a full mutation config targeting core source files and a scoped pilot config for one service.
- Added npm scripts to run the full or pilot mutation test suites.

## [0.0.12] - 2026-04-06

### Fixed
- The Docker build failure path now properly rejects its promise instead of hanging forever, a bug found by the chaos test suite.

### Changed
- Updated the chaos test suite's assertions now that the underlying bug is fixed.

## [0.0.11] - 2026-04-06

### Added
- Added a chaos engineering test suite covering fault injection and resilience across config parsing, Docker operations, local storage, git cloning, downloads, and network calls.
- Added an npm script to run the chaos suite and wired it into the full test pipeline.

## [0.0.10] - 2026-04-06

### Added
- Added a performance benchmark harness covering CLI throughput across configuration, filtering, storage, parsing, and argument-resolution scenarios.
- Added baseline comparison support for regression detection.
- Added npm scripts to run the full or quick benchmark suites.

## [0.0.9] - 2026-04-05

### Added
- Added a security test suite covering shell injection prevention, ID validation, path traversal, and safe database commands.

### Changed
- Extended the test helpers and existing test suites to match the new safe subprocess invocation pattern.

### Security
- Replaced unsafe shell-invoking subprocess calls with safe array-argument variants across the codebase, eliminating shell injection as a vulnerability class.
- Fixed a broken template literal that could allow unsafe input handling in one code path.
- Moved database passwords and SQL strings into safe argument positions, preventing shell metacharacter interpretation.
- Added strict validation for container naming and prefix inputs to prevent injection via Docker naming.
- Added path traversal prevention in the default config resolver.
- Moved branch name validation earlier in the pipeline for fail-fast rejection.
- Standardized container ID validation across services.
- Tightened bootstrap directory permissions.
- Removed now-unnecessary shell escaping now that commands use safe argument arrays.

## [0.0.8] - 2026-04-05

### Added
- Added strict port validation accepting only well-formed integers in the valid port range.
- Added port validation ahead of Docker command construction to reject bad values early.
- Added a fuzz test suite covering escaping, validation, and command construction edge cases across several modules.
- Added an npm script to run the fuzz suite and wired it into the full test pipeline.

### Fixed
- Environment variable escaping now neutralizes newline and carriage-return characters that could inject extra Docker flags.
- Container ID validation now requires the correct hex format instead of only checking length.

## [0.0.7] - 2026-04-05

### Added
- Added a boundary test suite covering config parsing, argument resolution, escaping, and key format edge cases.

### Fixed
- The config file parser now preserves values containing an equals sign.
- The config file reader no longer crashes on a missing coin or network config file; it now falls back to defaults with a warning.
- Docker environment variable values with special characters are now escaped before interpolation.
- Branch names with shell metacharacters are now rejected with a clear error.
- Test grep patterns and test names with special characters are now escaped to prevent injection.
- The local storage lock prompt no longer hangs in a non-interactive environment.

## [0.0.6] - 2026-04-05

### Added
- Added an end-to-end test suite validating complete CLI workflows across install, multi-coin setup, config overrides, precheck, update, reset, error handling, and exec/log commands.
- Added an npm script to run the e2e suite and wired it into the full test pipeline.

## [0.0.5] - 2026-04-05

### Added
- Added a smoke test suite verifying CLI operational readiness across module imports, command registration, config templates, and Docker command construction.
- Added an npm script to run the smoke suite first in the full test pipeline.

## [0.0.4] - 2026-04-05

### Added
- Added an integration test suite validating cross-module interactions across config, Docker commands, module lifecycle, status, hub/explorer updates, and database setup.
- Added shared test helpers for stubbing subprocess calls, HTTP calls, and building an isolated test environment.
- Added npm scripts to run the integration and full test suites.

## [0.0.3] - 2026-04-05

### Added
- Added a unit test suite covering all core modules.
- Added test infrastructure (mocha, chai, sinon, proxyquire, and an in-memory store) as dev dependencies.

## [0.0.2] - 2026-04-03

### Added
- Added support for a new indexer-sync module: constants, default config, Docker port mapping, image prefix whitelist entry, and auto-connect to chain/network Docker networks.
