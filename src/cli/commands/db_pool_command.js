/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * XChain Node - change the running database container's buffer pool
 ********************************************************************/
'use strict'

const os = require('os')
const path = require('path')
const config = require('../../config')
const { getDockerContainerImageName } = require('../../services/config_service')
const { resizePool } = require('../../services/database_service/pool_resize/resize')
const { engine } = require('../../services/database_service/pool_resize/docker_engine')
const { acquireDatabaseMaintenanceLock } = require('../../services/database_service/pool_resize/maintenance_lock')
const { resizeJournalPath } = require('../../services/database_service/pool_resize/operation_journal')
const { redactSecrets } = require('../../utils/helpers')

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

// Once the swap starts, an interrupted run would leave the database half swapped. A dropped
// terminal also breaks stdout, so write errors are swallowed rather than left uncaught.
function ignoreSignals() {
    for (const stream of [process.stdout, process.stderr]) stream.on('error', () => {})
    for (const signal of SIGNALS) {
        process.removeAllListeners(signal)
        process.on(signal, () => console.log(signal + ' ignored: the database swap has to finish or roll back'))
    }
}

function positiveInteger(name, raw) {
    if (!/^[1-9]\d*$/.test(String(raw))) throw new Error(`${name} must be a whole number above 0, not "${raw}"`)
    return Number(raw)
}

async function runPoolResize(options, injected = {}) {
    const deps = { config, engine, resizePool, getDockerContainerImageName, acquireDatabaseMaintenanceLock, ...injected }
    if (deps.config.EXTERNAL_DB) throw new Error('db-pool-resize changes the bundled database container; this node uses an external database')
    const stateDir = deps.config.XCHAIN_NODE_LOCK_DIR || path.join(os.homedir(), '.xchain-node')
    const waitSeconds = positiveInteger('database maintenance lock wait',
        deps.config.XCHAIN_DATABASE_MAINTENANCE_LOCK_WAIT_SECONDS || '900')
    const release = await deps.acquireDatabaseMaintenanceLock({
        lockPath: path.join(stateDir, 'database-maintenance.lock'), waitSeconds
    })
    try {
        const result = await deps.resizePool(deps.engine, {
            container: options.container || deps.getDockerContainerImageName(deps.config.DB_MODULE_NAME, '', ''),
            size: options.size,
            dryRun: options.dryRun === true,
            backupDir: options.backupDir || path.join(os.homedir(), 'xchain-backups'),
            journalPath: resizeJournalPath(stateDir),
            backupMaxAgeMinutes: positiveInteger('--backup-max-age-min', options.backupMaxAgeMin),
            readyTimeoutSec: positiveInteger('--ready-timeout-sec', options.readyTimeoutSec),
            acceptWriterExit1: options.acceptWriterExit1 === true,
            onCommit: ignoreSignals,
            log: (line) => console.log(line)
        })
        return result.ok ? 0 : 1
    } finally {
        await release()
    }
}

function registerDbPoolCommand(program, injected = {}) {
    program.command('db-pool-resize')
        .description('Recreate the bundled database container with another InnoDB buffer pool size, rolling back if it is not ready')
        .requiredOption('--size <size>', 'new buffer pool size, such as 8G')
        .option('--dry-run', 'run every check and print the change without making it')
        .option('--backup-dir <dir>', 'directory holding the xchain-backup.sh dumps (default ~/xchain-backups)')
        .option('--backup-max-age-min <minutes>', 'oldest dump that still counts as fresh', '120')
        .option('--ready-timeout-sec <seconds>', 'how long the new server may take before the old one is restored', '600')
        .option('--accept-writer-exit-1', 'go on when a writer exits 1 on stop, after reading its log')
        .option('--container <name>', 'database container to change (default this stack\'s)')
        .action(async (options) => {
            try {
                return process.exit(await runPoolResize(options, injected))
            } catch (err) {
                console.error('db-pool-resize failed: ' + redactSecrets(err && err.message ? err.message : err))
                return process.exit(1)
            }
        })
}

module.exports = { registerDbPoolCommand, runPoolResize }
