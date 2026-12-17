/*********************************************************************
 * Copyright © 2025–2026 Dankest, LLC
 * Based on XChain Platform by Dankest, LLC – https://dankest.llc
 * SPDX-License-Identifier: AGPL-3.0-or-later
 * `reset hub-checkpoints`: coordinate backup, rebuild and service lifecycle
 ********************************************************************/

'use strict'

const { execFile, spawn } = require('child_process')
const { promisify } = require('util')
const readline = require('readline')
const fs = require('fs')
const path = require('path')
const config = require('../config')
const dockerService = require('../services/docker_service')
const { stopModuleContainer } = require('../services/stop_budget_service')
const { statusChanged } = require('../services/status_service')
const {
    askMariadbRootPassword, getExternalDbConfig, executeNativeMariaDbCommand
} = require('../services/database_service')
const {
    VALIDATOR_STATE_TABLES,
    prepareValidatorStateReset,
    finishValidatorStateReset,
    printValidatorStateSummary
} = require('./reset_hub_validator_state')
const {
    REBUILD_TABLE, databaseTool, dockerName, queryCount
} = require('./reset_hub_checkpoint_database')
const {
    checkpointPlan, parseContainerList, parseMirrorChains, prepareCheckpointTargets, railStacks
} = require('./reset_hub_checkpoint_targets')
const { writeCheckpointBackup } = require('./reset_hub_checkpoint_backup')

const HUB_CHECKPOINT_TABLES = Object.freeze([
    'state_checkpoints', 'snapshot_checkpoints', 'anchor_published_checkpoints'
])
const MIRROR_CHECKPOINT_TABLE = 'state_checkpoints'
const CAPABILITY_TABLE = 'capability_snapshots'
const DOWN_STATES = new Set(['created', 'dead', 'exited'])

const hubCheckpointDefaults = {
    execFileAsync: promisify(execFile),
    spawn,
    fs,
    path,
    now: () => new Date(),
    backupDir: path.join(config.dataDir, 'backups', 'hub-checkpoints'),
    readline,
    stopContainer: dockerService.stopContainer,
    startContainer: dockerService.startContainer,
    getContainerStopSettings: dockerService.getContainerStopSettings,
    stopModuleContainer,
    statusChanged,
    rootPassword: () => askMariadbRootPassword(),
    getExternalDbConfig,
    executeNativeMariaDbCommand,
    mariadbDumpPath: '/usr/bin/mariadb-dump',
    EXTERNAL_DB: config.EXTERNAL_DB,
    NODE_PREFIX: config.NODE_PREFIX,
    HUB_MODULE_NAME: config.HUB_MODULE_NAME,
    INDEXER_MODULE_NAME: config.XChainService.XCHAIN_INDEXER
}

function live(container) {
    return !DOWN_STATES.has(String(container.State || '').toLowerCase())
}

function resetTables(withCapabilities, withValidatorState = false) {
    const extra = withCapabilities ? [CAPABILITY_TABLE] : []
    const validatorState = withValidatorState ? VALIDATOR_STATE_TABLES : []
    return {
        hub: HUB_CHECKPOINT_TABLES.concat(extra, validatorState),
        mirror: [MIRROR_CHECKPOINT_TABLE].concat(extra),
        withValidatorState
    }
}

function serviceFor(container, deps) {
    if (dockerName(container).endsWith('-xchain-indexer')) return deps.INDEXER_MODULE_NAME
    if (dockerName(container).endsWith('-xchain-explorer')) return 'xchain-explorer'
    return deps.HUB_MODULE_NAME
}

async function stopContainers(containers, stopped, deps) {
    for (const container of containers.filter(live)) {
        const id = container.ID || dockerName(container)
        const state = String(container.State || 'unknown').toLowerCase()
        if (state !== 'running') console.log(`Stopping ${dockerName(container)} reported as ${state}`)
        try {
            await deps.stopModuleContainer(deps.stopContainer, serviceFor(container, deps), '', '', id,
                undefined, deps.getContainerStopSettings)
        } catch (err) {
            const detail = (err && err.message) || String(err)
            throw new Error(`${dockerName(container)}: ${detail}`)
        }
        stopped.push(container)
    }
}

async function startContainers(containers, failures, deps) {
    for (const container of containers) {
        try {
            await deps.startContainer(container.ID || dockerName(container))
        } catch (err) {
            failures.push(`${dockerName(container)} (${(err && err.message) || String(err)})`)
        }
    }
}

async function refreshStatus(deps) {
    try {
        await deps.statusChanged()
    } catch (err) {
        console.log(`  WARNING: could not refresh service status (${(err && err.message) || String(err)})`)
    }
}

function containerNames(containers) {
    return containers.map(dockerName)
}

function validatorRecoveryLines(report) {
    if (!report) return []
    return [
        `  Validator-state backup: ${report.backupPath}`,
        `  Moved validator-state files: ${report.moved.length ? report.moved.join('; ') : '(none)'}`
    ]
}

async function leaveTargetsDown(err, stopped, targets, deps, validatorReport) {
    const stoppedServices = containerNames(stopped)
    const manualStart = containerNames(targets)
    const stoppedNames = new Set(stoppedServices)
    const alreadyDown = manualStart.filter(name => !stoppedNames.has(name))
    const detail = (err && err.message) || String(err)
    const message = [
        `Reset hub-checkpoints rebuild failed: ${detail}`,
        `  Services stopped by this run: ${stoppedServices.join(', ') || '(none)'}`,
        `  Target services already down: ${alreadyDown.join(', ') || '(none)'}`,
        ...validatorRecoveryLines(validatorReport),
        'Start these by hand only after rerunning reset hub-checkpoints to completion'
    ].join('\n')
    const failure = err instanceof Error ? err : new Error(detail)
    failure.message = message
    failure.stoppedServices = stoppedServices
    failure.manualStart = manualStart
    console.log(message)
    await refreshStatus(deps)
    throw failure
}

async function abortBeforeAnyWipe(kind, err, stopped, deps) {
    const failures = []
    await startContainers(stopped, failures, deps)
    console.log(`Aborted: ${kind} failed to stop (${(err && err.message) || String(err)}). No data was touched.`)
    if (stopped.length > 0) {
        console.log(`  Restarted ${stopped.length - failures.length} of ${stopped.length} already-stopped service(s).`)
    }
    if (failures.length > 0) console.log(`  STILL DOWN, start by hand: ${failures.join(', ')}`)
    if (stopped.length > 0) await refreshStatus(deps)
    return false
}

async function restoreAfterPreWipeFailure(err, stopped, deps) {
    const failures = []
    await startContainers(stopped, failures, deps)
    if (stopped.length > 0) await refreshStatus(deps)
    if (failures.length > 0) err.message += `. STILL DOWN, start by hand: ${failures.join(', ')}`
    throw err
}

function stackHubs(stacks) {
    return stacks.flatMap(stack => [stack.hub].concat(stack.peers))
}

async function confirmHubCheckpointReset(stacks, tables, deps) {
    if (!process.stdin.isTTY) throw new Error('reset hub-checkpoints requires --yes on a non-interactive terminal')
    console.warn('\nWARNING: this will IRREVERSIBLY replace checkpoint lineage on every discovered rail hub.')
    console.warn(`  Rail hubs: ${stackHubs(stacks).map(dockerName).join(', ')}`)
    console.warn(`  Hub tables: ${tables.hub.join(', ')}`)
    console.warn(`  Mirror tables: ${tables.mirror.join(', ')}\n`)
    const prompt = deps.readline.createInterface({ input: process.stdin, output: process.stdout })
    const answer = await new Promise(resolve => prompt.question('Type "yes" to confirm: ', resolve))
    prompt.close()
    return answer.trim().toLowerCase() === 'yes'
}

async function rebuildCheckpointTables(stacks, tables, deps) {
    const plan = checkpointPlan(stacks, tables)
    const rebuilt = []
    for (let index = 0; index < plan.length; index++) {
        const target = plan[index]
        const label = `${target.database}.${target.table}`
        try {
            await databaseTool(target.stack, REBUILD_TABLE, target.database, target.table, deps)
            rebuilt.push(label)
        } catch (err) {
            const detail = String((err && (err.stderr || err.message)) || err).trim()
            const notRebuilt = plan.slice(index + 1).map(item => `${item.database}.${item.table}`)
            throw new Error(
                `reset hub-checkpoints: rebuilding ${label} failed (${detail || 'database command failed'}); `
                + `its state is unknown. Already rebuilt: ${rebuilt.join(', ') || 'none'}. `
                + `Not rebuilt: ${notRebuilt.join(', ') || 'none'}`,
                { cause: err }
            )
        }
    }
}

async function printDryRun(stacks, tables, deps) {
    console.log('Hub checkpoint reset dry run:')
    console.log(`  Services: ${stackHubs(stacks).concat(stacks.flatMap(stack => stack.mirrors)).map(dockerName).join(', ')}`)
    for (const target of checkpointPlan(stacks, tables)) {
        const count = await queryCount(target.stack, target.database, target.table, deps)
        console.log(`  ${target.database}.${target.table}: ${count} row(s)`)
    }
    console.log('No services were stopped and no data was changed.')
}

async function stopResetTargets(stacks, deps) {
    const hubs = []
    const mirrors = []
    try {
        await stopContainers(stackHubs(stacks), hubs, deps)
    } catch (err) {
        await abortBeforeAnyWipe('a rail hub', err, hubs, deps)
        return null
    }
    try {
        await stopContainers(stacks.flatMap(stack => stack.mirrors), mirrors, deps)
    } catch (err) {
        await abortBeforeAnyWipe('a checkpoint mirror', err, mirrors.concat(hubs), deps)
        return null
    }
    return { hubs, mirrors }
}

function validatorQueryCount(stack, database, table, query, deps) {
    return queryCount(stack, database, table, query, deps)
}

async function prepareResetBackup(stacks, tables, stopped, deps) {
    let checkpointBackup
    try {
        const backup = deps.writeCheckpointBackup || writeCheckpointBackup
        checkpointBackup = await backup(stacks, tables, deps)
    } catch (err) {
        await restoreAfterPreWipeFailure(err, stopped, deps)
    }
    let validatorReport = null
    if (tables.withValidatorState) {
        try {
            validatorReport = await prepareValidatorStateReset(
                stacks, deps, validatorQueryCount, checkpointBackup.path)
            console.log(`Validator-state backup: ${validatorReport.backupPath}`)
        } catch (err) {
            await restoreAfterPreWipeFailure(err, stopped, deps)
        }
    }
    return { checkpointBackup, validatorReport }
}

async function finishReset(stacks, tables, stopped, validatorReport, deps) {
    const targets = stackHubs(stacks).concat(stacks.flatMap(stack => stack.mirrors))
    try {
        await rebuildCheckpointTables(stacks, tables, deps)
        if (tables.withValidatorState) {
            await finishValidatorStateReset(stacks, validatorReport, deps, validatorQueryCount)
        }
    } catch (err) {
        return leaveTargetsDown(err, stopped, targets, deps, validatorReport)
    }
    const restartFailures = []
    await startContainers(stopped, restartFailures, deps)
    if (restartFailures.length > 0) console.log(`  STILL DOWN, start by hand: ${restartFailures.join(', ')}`)
    await refreshStatus(deps)
    if (restartFailures.length) {
        throw new Error([
            'Services failed to restart: ' + restartFailures.join(', '),
            ...validatorRecoveryLines(validatorReport)
        ].join('\n'))
    }
    if (validatorReport) printValidatorStateSummary(validatorReport)
    return true
}

async function resetHubCheckpoints(force, overrides = {}, options = {}) {
    const deps = { ...hubCheckpointDefaults, ...overrides }
    const tables = resetTables(!!options.withCapabilities, !!options.withValidatorState)
    const mirrorChains = parseMirrorChains(options.mirrorChains)
    if (deps.EXTERNAL_DB) deps.externalDb = await deps.getExternalDbConfig()
    else deps.mariadbPassword = await deps.rootPassword()
    const listed = await deps.execFileAsync('docker', ['ps', '-a', '--no-trunc', '--format', '{{json .}}'])
    const stacks = railStacks(parseContainerList(listed), deps, mirrorChains)
    await prepareCheckpointTargets(stacks, tables, deps)
    if (options.dryRun) {
        await printDryRun(stacks, tables, deps)
        return true
    }
    if (!force && !(await confirmHubCheckpointReset(stacks, tables, deps))) return false
    const stoppedGroups = await stopResetTargets(stacks, deps)
    if (!stoppedGroups) return false
    const stopped = stoppedGroups.hubs.concat(stoppedGroups.mirrors)
    const { validatorReport } = await prepareResetBackup(stacks, tables, stopped, deps)
    return finishReset(stacks, tables, stopped, validatorReport, deps)
}

module.exports = { resetHubCheckpoints, writeCheckpointBackup }
