/* Copyright © 2025-2026 Dankest, LLC; SPDX-License-Identifier: AGPL-3.0-or-later */
'use strict'

const VALIDATOR_STATE_TABLES = Object.freeze([
    'validators', 'validator_capabilities', 'validator_rewards',
    'anchor_reward_attestations', 'anchor_published_archives', 'price_ingest_watermarks'
])

function validatorTableCountSql(table) {
    return `SELECT COUNT(*) FROM \`${table}\``
}

function unarchivedRewardCountSql() {
    return 'SELECT COUNT(*) FROM validator_rewards AS rewards '
        + 'WHERE rewards.batch_seq IS NOT NULL AND NOT EXISTS '
        + '(SELECT 1 FROM anchor_published_archives AS archives WHERE archives.batch_seq = rewards.batch_seq)'
}

function validatorStateBackupText(chunks) {
    const sections = chunks.map(({ database, dump }) => [
        `-- xchain-node database: ${database}`,
        `CREATE DATABASE IF NOT EXISTS \`${database}\`;`,
        `USE \`${database}\`;`,
        dump.trim(),
        `-- xchain-node end database: ${database}`
    ].join('\n'))
    return ['-- xchain-node validator-state backup v1', ...sections, ''].join('\n')
}

module.exports = {
    VALIDATOR_STATE_TABLES,
    validatorTableCountSql,
    unarchivedRewardCountSql,
    validatorStateBackupText
}
