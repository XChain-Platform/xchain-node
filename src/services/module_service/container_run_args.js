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
 * XChain Node - Module container run arguments
 ********************************************************************/

// The e2e suite container is created stopped (`docker create`) so it can join
// its sibling coin networks before the suite process starts; `docker run` takes
// one `--network` only, and the suite reaches the sibling miner seconds in.
function createVerbArgs(context, XChainService) {
    const stoppedFirst = context.onlyExecution && context.module === XChainService.XCHAIN_E2E_TEST
    return stoppedFirst ? ['create'] : ['run', '-d']
}

// One-shot execution containers (e.g. the e2e-test runner) must NOT get a
// restart policy: after their command exits, `unless-stopped` would restart
// them, re-running the suite and leaving the container "restarting" so the
// subsequent `docker rm` fails. Persistent service containers keep the policy.
// The same budget the CLI stops with is stamped on the container so an
// operator's plain `docker stop` or `docker restart` honours it too.
// Healthchecks only apply to persistent service containers. One-shot
// execution containers exit immediately after their command; a healthcheck
// would fire during the exit window and falsely mark them unhealthy.
// Cap json-file log growth on persistent containers so a long-running node
// cannot fill the host disk, and keep at least 48 h of history readable.
// 50m x 4 = 200 MB, enough for 48 h at the measured peak with headroom.
function buildContainerRunArgs(context, dependencies) {
    const { stopTimeoutArgs, buildHealthcheckArgs, getDockerNetwork, XChainService } = dependencies
    const { onlyExecution, module, environmentVariables, containerPrefix, volumeArgs,
        ulimitArgs, memoryArgs, coin, network, envArgs, portArgs, dockerCmdArgs } = context
    const restartArgs = onlyExecution ? [] : ['--restart', 'unless-stopped']
    const stopBudgetArgs = onlyExecution ? [] : stopTimeoutArgs(module)
    const healthcheckArgs = onlyExecution ? [] : buildHealthcheckArgs(module, environmentVariables)
    const logOptArgs = onlyExecution ? [] : ['--log-opt', 'max-size=50m', '--log-opt', 'max-file=4']
    return [
        ...createVerbArgs(context, XChainService), '--init', ...restartArgs, ...stopBudgetArgs, '--name', containerPrefix, '--hostname', containerPrefix,
        ...logOptArgs, ...volumeArgs, ...ulimitArgs, ...memoryArgs, ...healthcheckArgs,
        '--network', getDockerNetwork(coin, network), ...envArgs, ...portArgs,
        '-t', containerPrefix, ...(dockerCmdArgs ?? [])
    ]
}

module.exports = { buildContainerRunArgs }
