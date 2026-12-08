/*********************************************************************
 *
 * Copyright © 2025-2026 Dankest, LLC
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * XChain Node - root-resolved database query and dump command
 ********************************************************************/
'use strict'

const { spawn } = require('child_process')
const database = require('../../services/database_service')
const { dockerMariadbArgs, mariadbEnv } = require('../../utils/docker_mariadb')
const { redactSecrets } = require('../../utils/helpers')

function commandDependencies(overrides = {}) {
    return {
        spawn,
        stdin: process.stdin,
        askMariadbRootPassword: database.askMariadbRootPassword,
        getDatabaseContainerId: database.getDatabaseContainerId,
        dockerMariadbArgs,
        mariadbEnv,
        redactSecrets,
        ...overrides
    }
}

function assertDumpArguments(mode, databaseName) {
    if (mode !== 'query' && mode !== 'dump') throw new Error("mode must be 'query' or 'dump'")
    if (mode === 'query' && databaseName) throw new Error('query mode does not accept a database name')
    if (mode === 'dump' && !databaseName) throw new Error('dump mode requires a database name')
    if (databaseName && !/^[A-Za-z0-9_$]+$/.test(databaseName)) {
        throw new Error('unsafe database name: must match [A-Za-z0-9_$]+')
    }
}

function childExitCode(child) {
    return new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('close', code => resolve(Number.isInteger(code) ? code : 1))
    })
}

async function runDbRootCommand(mode, databaseName, injected = {}) {
    const deps = commandDependencies(injected)
    assertDumpArguments(mode, databaseName)
    const containerId = await deps.getDatabaseContainerId()
    if (!containerId) throw new Error('MariaDB container not found')
    const rootPassword = await deps.askMariadbRootPassword()
    if (!rootPassword) throw new Error('no MariaDB root password is available')
    const command = mode === 'query'
        ? ['mariadb', '-u', 'root', '-N']
        : ['mariadb-dump', '-u', 'root', '--single-transaction', '--routines', '--triggers', databaseName]
    const args = deps.dockerMariadbArgs(containerId, command, { interactive: mode === 'query' })
    const child = deps.spawn('docker', args, {
        stdio: [mode === 'query' ? 'pipe' : 'ignore', 'inherit', 'inherit'],
        env: deps.mariadbEnv(rootPassword)
    })
    const exit = childExitCode(child)
    if (mode === 'query') deps.stdin.pipe(child.stdin)
    return exit
}

function registerDbDumpCommands(program, injected = {}) {
    const deps = commandDependencies(injected)
    program.command('db-root-run')
        .description('Run a root MariaDB query or dump through the shared credential resolver')
        .argument('<mode>', '(query, dump)')
        .argument('[database]', 'database name required by dump mode')
        .action(async (mode, databaseName) => {
            try {
                return process.exit(await runDbRootCommand(mode, databaseName, deps))
            } catch (err) {
                console.error('db-root-run failed: ' + deps.redactSecrets(err && err.message ? err.message : err))
                return process.exit(1)
            }
        })
}

module.exports = { registerDbDumpCommands, runDbRootCommand }
