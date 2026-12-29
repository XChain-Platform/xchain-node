/*********************************************************************
 *
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * This file is part of XChain Platform. Licensed under the GNU Affero
 * General Public License v3.0 or later; see LICENSE.md. A commercial
 * license (without AGPL source-disclosure terms) is available -
 * contact legal@dankest.llc.
 *
 **********************************************************************
 * XChain Node - CLI
 * Commander setup and command definitions
 ********************************************************************/

const config = require('../config')
const { HUB_MODULE_NAME } = config
const { resolveArgs } = require('../services/config_service')
const { validateTarget } = require('../services/dump_restore_service')
const { resolveNoRefInstallTarget: defaultResolveNoRefInstallTarget } = require('../services/install_target_service')

// How long a release update re-taking the lock its self-update step handed back waits
// at least, so a mutator that slipped into that gap delays the update instead of refusing it.
const SELF_UPDATE_HANDOFF_WAIT_MS = 30000

function dispatchSettings(config) {
    const commandsNeedingVersions = ['install', 'update']
    // Read-only commands only display state and never change which services
    // are installed/running, so they don't need to push local config to the
    // hub/explorer. Skipping the push keeps them fast and avoids the lengthy
    // updateconfig round-trip on multi-coin nodes. Any command NOT listed here
    // (install, update, start, stop, restart, uninstall, reset, sync, …) still
    // pushes; the default is to sync, so a new/unknown command stays safe.
    const readOnlyCommands = ['ps', 'tail', 'logs', 'monitor', 'tailmonitor', 'bootstrap-combos', 'bootstrap-republish-due']
    // Commands that mutate stack state (containers, images, DBs, config
    // pushes). Two of these interleaving from concurrent shells can corrupt an
    // install mid-flight, so they serialize on a pidfile lock; a second
    // invocation is refused with a clear message instead of interleaving.
    // `e2etest` is included: its action does its own docker build/run/rm, so it
    // must stay serialized against install/update the same way the others are.
    // `clear-reorg-halt` is included, dry runs too: its database-intact check and
    // the audited clear it writes must not interleave with reset, restore or recreate.
    // `bootstrap-restore-rehearsal` is included: it creates and drops a disposable
    // database on the shared MariaDB, so it holds the lock from preCheck to exit.
    // `db-pool-resize` swaps the database container itself and holds the lock to exit.
    const mutatingCommands = ['install', 'update', 'recreate', 'uninstall', 'reset', 'restore-dump', 'bootstrap', 'sync', 'start', 'stop', 'restart', 'rollback', 'autoheal', 'e2etest', 'clear-reorg-halt', 'bootstrap-restore-rehearsal', 'bootstrap-republish-clear', 'db-pool-resize']
    // These commands can write persistent container state, but retain the bounded
    // non-mutating wait before starting. Once started, they hold the lock to exit.
    const holdToExitCommands = ['exec', 'shell', 'db-root-run']
    // How long a non-mutating command blocks for a lock-holding mutator before
    // giving up (bounded so a read-only command pauses, then errors clearly,
    // rather than corrupting the stack by provisioning concurrently). Tunable.
    const LOCK_WAIT_MS = parseInt(config.XCHAIN_NODE_LOCK_WAIT_MS || '15000', 10) || 15000
    // How long a MUTATING command blocks for a lock holder before refusing. Zero
    // keeps the interactive contract below; an unattended caller sets it so a
    // scheduled run waits out a deploy instead of losing its work.
    const MUTATING_LOCK_WAIT_MS = parseInt(config.XCHAIN_NODE_MUTATING_LOCK_WAIT_MS || '0', 10) || 0
    return { commandsNeedingVersions, readOnlyCommands, mutatingCommands, holdToExitCommands, LOCK_WAIT_MS, MUTATING_LOCK_WAIT_MS }
}

function skipsPreAction(actionCommand) {
    const commandName = actionCommand.name()
    // `validator` subcommands are offline (key generation + local config
    // file writes). They must NOT trigger the Docker/MariaDB precheck, so an
    // operator can prepare their validator identity before any stack is up.
    // Writers still lock: init to exit (validatorLockLabel), stake/unstake sends (validatorSendLock).
    const parentName = actionCommand.parent && actionCommand.parent.name()
    if (commandName === 'validator' || parentName === 'validator') return true
    // `rollback` is declared but unimplemented: its action only names the
    // reset-and-restore recovery path and exits non-zero. Provisioning
    // Docker/MariaDB/hub and taking the mutating lock to reach a two-line
    // refusal is what made it read as a hang. Measured 2026-08-30 while
    // repairing a regtest indexer: an operator reached for `rollback`
    // mid-incident and waited ~10 minutes on a command that printed nothing.
    // It stays listed in mutatingCommands above so that a real
    // implementation, which would drop this early return, is serialized.
    if (commandName === 'rollback') return true
    // `bootstrap-republish-due` reads one local JSON file and prints it. It
    // must not provision Docker/MariaDB or take the command lock: the
    // publisher asks it on EVERY run, and a read-only command that waits out
    // a lock holder exits non-zero, which the publisher would read as "no
    // combo is due" and silently drop the forced republish this whole
    // mechanism exists to guarantee.
    // db-pool-resize skips preCheck: it must change only the database container, and preCheck
    // would provision the bundled database and hub around it.
    // db-root-run skips preCheck so stdout contains only MariaDB bytes. It still
    // takes the command lock because password resolution writes credentials and
    // query mode can write the database.
    return commandName === 'db-root-run' || commandName === 'db-pool-resize'
        || commandName === 'bootstrap-republish-due' || commandName === 'bootstrap-republish-clear'
}

// A reset aimed at a stack this CLI did not install (--db-container) gets only the local docker checks. The bundled
// DB provisioning, the module scan, the hub install and the config push all act on this CLI's own stack, and the
// push would carry its DB hosts over the other stack's entries on a shared hub and explorer.
function preCheckOptionsFor(commandName, actionCommand) {
    const opts = typeof actionCommand.opts === 'function' ? actionCommand.opts() : null
    if (commandName === 'reset' && opts && opts.dbContainer) return [{ localOnly: true }]
    // Keep autoheal on decoder and indexer containers; never provision a stopped or missing hub for it.
    if (commandName === 'autoheal') return [{ hubPushOptional: true, skipHubInstall: true }]
    if (updatesAPipelineService(commandName, actionCommand)) return [{ hubPushOptional: true }]
    // reset hub-checkpoints is the repair for a federation that cannot commit, so that hub's refusal must not block it.
    if (commandName === 'reset' && (actionCommand.args || [])[0] === 'hub-checkpoints') return [{ hubPushOptional: true }]
    if (replacesHubContainer(commandName, actionCommand)) return [{ replacesHub: true }]
    return []
}

// True when this run itself puts a new hub container in place: `update` of the hub or of
// all, and `recreate` of the hub. A restart or an install of an installed hub keeps it.
function replacesHubContainer(commandName, actionCommand) {
    if (commandName !== 'update' && commandName !== 'recreate') return false
    try {
        const resolved = resolveArgs((actionCommand && actionCommand.args) || [],
            { expectBranch: commandName === 'update', defaultBranch: null })
        return resolved.service === HUB_MODULE_NAME || (commandName === 'update' && resolved.service === 'all')
    } catch {
        return false
    }
}

// An `update` of the decoder or indexer gets the same allowance as autoheal.
// Those are the containers whose fault leaves an answering hub unable to commit
// a push: an indexer stalled far behind its tip fails the hub's stake-weight
// read closed and empties its validator set. Refusing the update would block the
// one redeploy that clears that stall. Targeting goes through resolveArgs, the
// classifier the action itself uses; `all` and every other service still abort.
const PUSH_OPTIONAL_UPDATE_SERVICES = ['xchain-decoder', 'xchain-indexer']
function updatesAPipelineService(commandName, actionCommand) {
    if (commandName !== 'update') return false
    try {
        const resolved = resolveArgs((actionCommand && actionCommand.args) || [], { expectBranch: true, defaultBranch: null })
        return PUSH_OPTIONAL_UPDATE_SERVICES.includes(resolved.service)
    } catch {
        return false
    }
}

// Name the lock for a validator subcommand that must serialize, or null for one
// that need not. `init` writes the signing key, settings, capabilities and wallets
// one file at a time, and a concurrent `install`/`update xchain-hub` mounts them.
function validatorLockLabel(actionCommand) {
    const parentName = actionCommand.parent && actionCommand.parent.name()
    if (parentName !== 'validator') return null
    return actionCommand.name() === 'init' ? 'validator init' : null
}

// Build a lock held only between hold() and release(), refusing a held lock the way
// any mutator does; `validator stake|unstake --broadcast` and interactive menu actions use it.
function scopedCommandLock(command, deps) {
    const { MUTATING_LOCK_WAIT_MS } = dispatchSettings(deps.config || {})
    let release = null
    const onExit = () => { if (release) release() }
    return {
        hold() {
            if (release) return
            release = deps.acquireCommandLock({ command, waitMs: MUTATING_LOCK_WAIT_MS })
            process.on('exit', onExit)
        },
        release() {
            if (!release) return
            const drop = release
            release = null
            process.removeListener('exit', onExit)
            drop()
        }
    }
}

// Hold the lock only while a validator stake/unstake sends, never through the indexer wait.
const validatorSendLock = scopedCommandLock

// Floor a release update's wait at the handoff wait, since its self-update step just released the lock.
function lockSettingsFor(commandName, settings, config) {
    if (commandName !== 'update' || !(config && config.XCHAIN_NODE_UPDATE_TARGET)) return settings
    return { ...settings, MUTATING_LOCK_WAIT_MS: Math.max(settings.MUTATING_LOCK_WAIT_MS, SELF_UPDATE_HANDOFF_WAIT_MS) }
}

// preCheck provisions shared containers/DB/hub (buildDatabaseModule,
// ensureXchainNodeAccess, scanAndRegisterModules, installHubModule) for
// EVERY non-validator command, not just the mutating ones. Running that
// provisioning unlocked lets a concurrent `ps`/`e2etest`/`exec` tear down
// and rebuild the hub out from under a lock-holding `update` mid docker
// build. So acquire the lock around preCheck for every command.
//
// A mutating command keeps the lock through its whole action and refuses a held
// lock unless asked to wait. `exec` and `shell` also hold through their actions
// because either can write persistent container state, but they retain the
// bounded wait used by other non-mutating commands. Read-only long-running
// commands release after preCheck so they do not pin the lock for their lifetime.
function commandLock(commandName, settings, acquireCommandLock,
    holdThroughAction = settings.mutatingCommands.includes(commandName)) {
    const holdToExit = holdThroughAction || settings.holdToExitCommands.includes(commandName)
    let release
    try {
        release = acquireCommandLock({
            command: commandName,
            waitMs: holdThroughAction ? settings.MUTATING_LOCK_WAIT_MS : settings.LOCK_WAIT_MS
        })
    } catch (err) {
        console.error(err.message)
        process.exit(1)
        return null
    }
    if (holdToExit) {
        // Release only on process exit (also covers throws and SIGINT/SIGTERM
        // via the default handlers ending the process).
        process.on('exit', release)
        process.on('SIGINT', () => process.exit(130))
        process.on('SIGTERM', () => process.exit(143))
    }
    return { holdThroughAction: holdToExit, release }
}

// A no-ref install decides its release or recorded-branch target once, here, so the hub
// preCheck provisions and the modules the action installs are staged from the same ref.
async function noRefInstallTarget(commandName, actionCommand, resolver) {
    if (commandName !== 'install') return null
    let resolved = null
    try { resolved = resolveArgs(actionCommand.args || [], { expectBranch: true, defaultBranch: null }) }
    catch { return null }
    if (resolved.branch) return null
    const resolveTarget = resolver || defaultResolveNoRefInstallTarget
    return resolveTarget()
}

// The CLI moves itself BEFORE anything else runs for a release update:
// ahead of the lock (the re-executed child takes it), ahead of preCheck
// (the child's preCheck is the one that should run, at the new code).
// Nothing to do answers quickly and the command continues here.
//
// The ref the action is about to install at, so the hub preCheck
// provisions is staged from it too. Read with the SAME classifier
// the action uses rather than "the first positional", because the
// args are order-independent and only resolveArgs knows which one
// is a ref (`install regtest` names a network, not a branch). A
// no-ref update takes the tag its self-update step handed on; any
// other command naming no ref, or an arg shape resolveArgs refuses,
// yields null and the previous default-branch behaviour.
//
// Whether this command could bring a crash-looping hub back, which
// is the only thing that lets preCheck's config push degrade to a
// warning instead of aborting the command that would fix the hub.
//
// Anonymous usage telemetry (default-on, opt-out). Fire-and-forget:
// a failure here must never block or break the command being run.
//
// One line when a newer release exists, on every command that reached
// this point. `update` is the command it recommends, so it says nothing
// there. Cached an hour, silent offline, never throws.
async function reportAfterPreCheck(commandName, thisCommand, actionCommand, maybeReportTelemetry, noticeNewerRelease) {
    try {
        const optOut = thisCommand.opts().telemetry === false
        await maybeReportTelemetry(actionCommand.name(), optOut)
    } catch { /* telemetry is best-effort */ }
    if (commandName !== 'update') {
        await noticeNewerRelease()
    }
}

// True when the restore-dump arguments were refused (message printed, exit requested).
function refuseBadRestoreDumpArgs(actionCommand, deps, redactSecrets) {
    const validate = deps.validateRestoreDumpArgs || defaultValidateRestoreDumpArgs
    const [service, chain, network] = actionCommand.args || []
    const options = typeof actionCommand.opts === 'function' ? actionCommand.opts() : {}
    try {
        validate(service, chain, network, { allowMainnet: options.allowMainnet === true })
        return false
    } catch (err) {
        console.error('restore-dump failed: ' + redactSecrets(err && err.message ? err.message : err))
        process.exit(1)
        return true
    }
}

function defaultValidateRestoreDumpArgs(service, chain, network, options) {
    return validateTarget(service, chain, network, options, { config })
}

function lockWithoutPreAction(commandName, actionCommand, settings, deps) {
    if (!['bootstrap-republish-clear', 'db-root-run', 'db-pool-resize'].includes(commandName)) return
    const lock = commandLock(
        commandName, lockSettingsFor(commandName, settings, deps.config), deps.acquireCommandLock)
    if (lock && commandName === 'db-root-run') actionCommand.commandLockRelease = lock.release
}

async function beforeAction(thisCommand, actionCommand, settings, deps) {
    const {
        setVerbose, maybeSelfUpdateBeforeUpdate, redactSecrets,
        acquireCommandLock, preCheck, refForPreCheck, commandRepairsHub,
        maybeReportTelemetry, noticeNewerRelease, resolveNoRefInstallTarget
    } = deps
    setVerbose(thisCommand.opts().verbose ?? false)
    if (thisCommand.opts().verbose) console.log("Checking xchain-node structure")
    const commandName = actionCommand.name()
    // Hold the lock to exit for a validator file writer, still skipping preCheck.
    const validatorLabel = validatorLockLabel(actionCommand)
    if (validatorLabel) {
        commandLock(validatorLabel, settings, acquireCommandLock, true)
        return
    }
    // Refuse a malformed restore-dump before it takes the lock or provisions anything: a bad service, chain
    // or network is decided from the arguments alone, so it must not pay for the preCheck hub config push.
    if (commandName === 'restore-dump' && refuseBadRestoreDumpArgs(actionCommand, deps, redactSecrets)) return
    if (skipsPreAction(actionCommand)) {
        lockWithoutPreAction(commandName, actionCommand, settings, deps)
        return
    }

    if (commandName === 'update') {
        try {
            await maybeSelfUpdateBeforeUpdate(actionCommand.args || [])
        } catch (err) {
            console.error('update failed: ' + redactSecrets(err && err.message ? err.message : err))
            return process.exit(1)
        }
    }

    const lock = commandLock(commandName, lockSettingsFor(commandName, settings, deps.config), acquireCommandLock)
    if (!lock) return
    try {
        let installTarget = null
        try { installTarget = await noRefInstallTarget(commandName, actionCommand, resolveNoRefInstallTarget) }
        catch (err) {
            console.error('install failed: ' + redactSecrets(err && err.message ? err.message : err))
            return process.exit(1)
        }
        if (installTarget) actionCommand.resolvedInstallTarget = installTarget
        const preCheckArgs = preCheckOptionsFor(commandName, actionCommand)
        if (installTarget) preCheckArgs[0] = { ...preCheckArgs[0], installTarget }
        await preCheck(
            settings.commandsNeedingVersions.includes(commandName),
            !settings.readOnlyCommands.includes(commandName),
            refForPreCheck(commandName, actionCommand),
            commandRepairsHub(commandName, actionCommand),
            ...preCheckArgs
        )
    } finally {
        // Non-mutating commands hand the lock back as soon as provisioning is
        // done; mutating commands keep it (released on exit) for their action.
        if (!lock.holdThroughAction) lock.release()
    }
    await reportAfterPreCheck(commandName, thisCommand, actionCommand, maybeReportTelemetry, noticeNewerRelease)
}

function installDispatch(program, deps) {
    const settings = dispatchSettings(deps.config)
    program.hook('preAction', (thisCommand, actionCommand) =>
        beforeAction(thisCommand, actionCommand, settings, deps))
}

module.exports = { installDispatch, dispatchSettings, validatorSendLock, scopedCommandLock, SELF_UPDATE_HANDOFF_WAIT_MS }
