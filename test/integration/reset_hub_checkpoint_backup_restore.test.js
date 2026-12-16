'use strict'

const { expect } = require('chai')
const childProcess = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { promisify } = require('util')
const mariadb = require('mariadb')
const { writeCheckpointBackup } = require('../../src/cli/reset_hub_checkpoints')

const SCRATCH = path.resolve(__dirname, '../../tmp/lane-scratch')
const IMAGE = 'mariadb:11.8'
const SOURCE = 'checkpoint_restore_source'
const RESTORED = 'checkpoint_restore_target'

const TABLES = [
    {
        name: 'state_checkpoints',
        ddl: `CREATE TABLE state_checkpoints (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
            chain VARCHAR(10) NOT NULL,
            network VARCHAR(20) NOT NULL,
            block_index BIGINT UNSIGNED NOT NULL,
            block_hash VARCHAR(64) NOT NULL,
            ledger_hash VARCHAR(64) NOT NULL,
            actions_hash VARCHAR(64) NOT NULL,
            contract_hash VARCHAR(64) NOT NULL,
            checkpoint_seq BIGINT UNSIGNED NOT NULL,
            snapshot_block BIGINT UNSIGNED NOT NULL,
            supersedes_from BIGINT UNSIGNED,
            rules_digest CHAR(64),
            state_root CHAR(64),
            state_root_version TINYINT UNSIGNED,
            block_merkle_root CHAR(64),
            block_merkle_version TINYINT UNSIGNED,
            validator_signatures TEXT NOT NULL,
            anchor_txid VARCHAR(64),
            batch_seq BIGINT UNSIGNED,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (id),
            UNIQUE KEY uq_chain_seq (chain, network, checkpoint_seq),
            KEY sc_chain_blk (chain, network, block_index)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci`,
        insert: `INSERT INTO state_checkpoints
            (chain, network, block_index, block_hash, ledger_hash, actions_hash, contract_hash,
             checkpoint_seq, snapshot_block, supersedes_from, rules_digest, state_root,
             state_root_version, block_merkle_root, block_merkle_version,
             validator_signatures, anchor_txid, batch_seq)
            VALUES ('', '', 0, '', '', '', '', 0, 0, NULL, NULL, NULL, NULL, NULL, NULL, '雪', '', NULL)`
    },
    {
        name: 'snapshot_checkpoints',
        ddl: `CREATE TABLE snapshot_checkpoints (
            id BIGINT NOT NULL AUTO_INCREMENT,
            chain VARCHAR(10) NOT NULL,
            network VARCHAR(16) NOT NULL,
            block_index BIGINT UNSIGNED NOT NULL,
            block_hash CHAR(64) NOT NULL,
            state_root CHAR(64) NOT NULL,
            state_root_version INT NOT NULL,
            validator_signatures MEDIUMTEXT NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            invalidated_at DATETIME NULL DEFAULT NULL,
            active_block_index BIGINT UNSIGNED GENERATED ALWAYS AS
                (IF(invalidated_at IS NULL, block_index, NULL)) STORED,
            PRIMARY KEY (id),
            UNIQUE KEY uq_snap_ckpt_active (chain, network, active_block_index)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci`,
        insert: `INSERT INTO snapshot_checkpoints
            (chain, network, block_index, block_hash, state_root, state_root_version,
             validator_signatures, invalidated_at)
            VALUES ('', '', 0, '', '', -7, '雪', NULL)`
    },
    {
        name: 'anchor_published_checkpoints',
        ddl: `CREATE TABLE anchor_published_checkpoints (
            chain VARCHAR(10) NOT NULL,
            network VARCHAR(20) NOT NULL,
            checkpoint_seq BIGINT UNSIGNED NOT NULL,
            txid VARCHAR(64),
            sent_doge_height BIGINT UNSIGNED DEFAULT NULL,
            intent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            sent_at DATETIME NULL DEFAULT NULL,
            settled_at DATETIME NULL DEFAULT NULL,
            PRIMARY KEY (chain, network, checkpoint_seq),
            KEY idx_intent (intent_at)
        ) ENGINE=InnoDB`,
        insert: `INSERT INTO anchor_published_checkpoints
            (chain, network, checkpoint_seq, txid, sent_doge_height, sent_at, settled_at)
            VALUES ('', '', 0, '', NULL, NULL, NULL)`
    },
    {
        name: 'capability_snapshots',
        ddl: `CREATE TABLE capability_snapshots (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
            snapshot_block BIGINT UNSIGNED NOT NULL,
            capability VARCHAR(20) NOT NULL,
            signing_pubkey VARCHAR(64) NOT NULL,
            amount VARCHAR(250) NOT NULL,
            source VARCHAR(255) NOT NULL DEFAULT '',
            btc_chain_id CHAR(64) NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (id),
            UNIQUE KEY uq_cap_snap (snapshot_block, capability, signing_pubkey, source),
            KEY cap_block (capability, snapshot_block)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci`,
        insert: `INSERT INTO capability_snapshots
            (snapshot_block, capability, signing_pubkey, amount, source, btc_chain_id)
            VALUES (0, '', '', '123456789012345678901234567890.123456789012345678901234567890', '', NULL)`
    },
    {
        name: 'validators',
        ddl: `CREATE TABLE validators (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            signing_pubkey CHAR(64) NOT NULL UNIQUE,
            addr VARCHAR(255) NOT NULL,
            chains VARCHAR(50) DEFAULT NULL,
            status ENUM('active','suspended','removed') NOT NULL DEFAULT 'active',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB`,
        insert: "INSERT INTO validators (signing_pubkey, addr, chains) VALUES ('', '', NULL)"
    },
    {
        name: 'validator_capabilities',
        ddl: `CREATE TABLE validator_capabilities (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            signing_pubkey CHAR(64) NOT NULL,
            capability ENUM('price','cross_chain','oracle_publish','attestation','full_node') NOT NULL,
            qualified TINYINT(1) NOT NULL DEFAULT 0,
            self_test_ok TINYINT(1) NOT NULL DEFAULT 0,
            enabled TINYINT(1) NOT NULL DEFAULT 1,
            self_test_at DATETIME NULL DEFAULT NULL,
            self_test_msg VARCHAR(255),
            qualified_at_block BIGINT UNSIGNED NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            UNIQUE KEY uq_pubkey_capability (signing_pubkey, capability),
            KEY idx_qualified (qualified, capability),
            KEY idx_selftest (self_test_ok, capability),
            KEY idx_enabled (enabled, capability)
        ) ENGINE=InnoDB`,
        insert: `INSERT INTO validator_capabilities
            (signing_pubkey, capability, qualified, self_test_ok, enabled,
             self_test_at, self_test_msg, qualified_at_block)
            VALUES ('', 'price', 0, 0, 0, NULL, '雪', NULL)`
    },
    {
        name: 'validator_rewards',
        ddl: `CREATE TABLE validator_rewards (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            validator_pubkey CHAR(64) NOT NULL,
            round_number BIGINT NOT NULL,
            reward_type VARCHAR(20) NOT NULL DEFAULT 'oracle_round',
            amount VARCHAR(40) NOT NULL,
            block_index BIGINT NULL,
            batch_seq BIGINT NULL,
            claimed TINYINT(1) NOT NULL DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            round_qualifier BIGINT NOT NULL DEFAULT 0,
            UNIQUE KEY uq_reward
                (validator_pubkey, round_number, reward_type, round_qualifier),
            KEY idx_validator (validator_pubkey),
            KEY idx_round (round_number),
            KEY idx_unclaimed (validator_pubkey, claimed),
            KEY idx_batch_seq (batch_seq)
        ) ENGINE=InnoDB`,
        insert: `INSERT INTO validator_rewards
            (validator_pubkey, round_number, reward_type, amount, block_index,
             batch_seq, claimed, round_qualifier)
            VALUES ('', -7, '', '1234567890123456789012345678901234567890', -7, NULL, 0, 0)`
    },
    {
        name: 'anchor_reward_attestations',
        ddl: `CREATE TABLE anchor_reward_attestations (
            id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            chain VARCHAR(10) NOT NULL,
            network VARCHAR(20) NOT NULL,
            reward_type VARCHAR(32) NOT NULL,
            round_reference BIGINT UNSIGNED NOT NULL,
            snapshot_block BIGINT UNSIGNED NOT NULL,
            publisher VARCHAR(64) NOT NULL,
            reward_amount VARCHAR(32) NOT NULL,
            publisher_attestations TEXT NOT NULL,
            doge_anchor_txid VARCHAR(64) DEFAULT NULL,
            admit_block_btc BIGINT UNSIGNED DEFAULT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY uq_reward_tuple
                (chain, network, reward_type, round_reference, snapshot_block, publisher),
            KEY idx_snapshot_block (network, snapshot_block)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8 COLLATE=utf8_general_ci`,
        insert: `INSERT INTO anchor_reward_attestations
            (chain, network, reward_type, round_reference, snapshot_block, publisher,
             reward_amount, publisher_attestations, doge_anchor_txid, admit_block_btc)
            VALUES ('', '', '', 0, 0, '', '', '雪', '', NULL)`
    },
    {
        name: 'anchor_published_archives',
        ddl: `CREATE TABLE anchor_published_archives (
            network VARCHAR(20) NOT NULL,
            batch_seq BIGINT UNSIGNED NOT NULL,
            txid VARCHAR(64),
            intent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            sent_at DATETIME NULL DEFAULT NULL,
            settled_at DATETIME NULL DEFAULT NULL,
            PRIMARY KEY (network, batch_seq),
            KEY idx_open_intent (network, settled_at, intent_at)
        ) ENGINE=InnoDB`,
        insert: `INSERT INTO anchor_published_archives
            (network, batch_seq, txid, sent_at, settled_at)
            VALUES ('', 0, '', NULL, NULL)`
    },
    {
        name: 'price_ingest_watermarks',
        ddl: `CREATE TABLE price_ingest_watermarks (
            network VARCHAR(20) NOT NULL DEFAULT '',
            source_chain VARCHAR(10) NOT NULL,
            retraction_generation BIGINT NOT NULL DEFAULT 0,
            from_action_index BIGINT NOT NULL DEFAULT 0,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (network, source_chain)
        ) ENGINE=InnoDB`,
        insert: `INSERT INTO price_ingest_watermarks
            (network, source_chain, retraction_generation, from_action_index)
            VALUES ('', '', -7, -7)`
    },
    {
        name: 'dump_edge_cases',
        ddl: `CREATE TABLE dump_edge_cases (
            empty_text VARCHAR(8) NOT NULL,
            empty_blob BLOB NOT NULL,
            nullable_text TEXT NULL,
            zero_value BIGINT NOT NULL,
            negative_value BIGINT NOT NULL,
            utf8_value VARCHAR(32) CHARACTER SET utf8mb4 NOT NULL,
            large_decimal DECIMAL(65,30) NOT NULL
        ) ENGINE=InnoDB`,
        insert: `INSERT INTO dump_edge_cases VALUES
            ('', X'', NULL, 0, -7, '雪', 123456789012345678901234567890.123456789012345678901234567890)`
    }
]

function docker(args, options = {}) {
    return childProcess.execFileSync('docker', args, {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options
    }).trim()
}

async function rows(config, sql, multipleStatements = false) {
    const connection = await mariadb.createConnection({
        host: config.host,
        port: config.port,
        user: config.root_user,
        password: config.root_password,
        ...(config.database ? { database: config.database } : {}),
        rowsAsArray: true,
        multipleStatements,
        connectTimeout: 5000
    })
    try {
        return await connection.query(sql)
    } finally {
        await connection.end()
    }
}

function normalized(value) {
    if (Buffer.isBuffer(value)) return { buffer: value.toString('hex') }
    if (value instanceof Date) return { date: value.toISOString() }
    if (typeof value === 'bigint') return value.toString()
    return value
}

describe('hub-checkpoint backup real MariaDB restore', function () {
    this.timeout(180000)

    it('restores every cleared hub table and matches source checksums', async function () {
        try {
            docker(['info'])
        } catch {
            this.skip()
            return
        }

        fs.mkdirSync(SCRATCH, { recursive: true, mode: 0o700 })
        fs.chmodSync(SCRATCH, 0o700)
        const passwordPath = path.join(SCRATCH,
            `mariadb-root-${process.pid}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}`)
        const password = crypto.randomBytes(32).toString('hex')
        fs.writeFileSync(passwordPath, password + '\n', { flag: 'wx', mode: 0o600 })
        expect(fs.statSync(passwordPath).mode & 0o777).to.equal(0o600)

        let containerId = null
        try {
            containerId = docker([
                'run', '--rm', '-d',
                '--mount', `type=bind,src=${passwordPath},dst=/run/secrets/root-password,readonly`,
                '--env', 'MARIADB_ROOT_PASSWORD_FILE=/run/secrets/root-password',
                '--env', 'MARIADB_ROOT_HOST=%',
                '--publish', '127.0.0.1::3306',
                IMAGE, '--max-connections=100'
            ])
            expect(containerId).to.match(/^[a-f0-9]{12,64}$/)
            const endpoint = docker(['port', containerId, '3306/tcp']).split(/\r?\n/)[0]
            const port = Number(endpoint.slice(endpoint.lastIndexOf(':') + 1))
            expect(port).to.be.within(1, 65535)
            const root = {
                host: '127.0.0.1', port, root_user: 'root', root_password: password
            }

            let ready = false
            const deadline = Date.now() + 90000
            while (!ready && Date.now() < deadline) {
                try {
                    await rows(root, 'SELECT 1')
                    ready = true
                } catch {
                    await new Promise(resolve => setTimeout(resolve, 500))
                }
            }
            expect(ready).to.equal(true)

            await rows(root, `CREATE DATABASE \`${SOURCE}\``)
            await rows(root, `CREATE DATABASE \`${RESTORED}\``)
            const source = { ...root, database: SOURCE }
            for (const table of TABLES) {
                await rows(source, table.ddl)
                await rows(source, table.insert)
            }

            const backup = await writeCheckpointBackup([
                {
                    database: { ID: containerId },
                    hubDatabases: [SOURCE],
                    mirrorTables: []
                }
            ], {
                hub: TABLES.map(table => table.name), mirror: []
            }, {
                EXTERNAL_DB: false,
                mariadbPassword: password,
                execFileAsync: promisify(childProcess.execFile),
                spawn: childProcess.spawn,
                fs,
                path,
                backupDir: SCRATCH,
                now: () => new Date()
            })
            expect(fs.statSync(backup.path).mode & 0o777).to.equal(0o600)
            const dump = fs.readFileSync(backup.path, 'utf8')
            for (const table of TABLES) {
                expect(dump.split(/\r?\n/).filter(line =>
                    line.startsWith(`INSERT INTO \`${table.name}\``))).to.have.length(1)
            }
            const restoredDump = dump.replace(`USE \`${SOURCE}\`;`, `USE \`${RESTORED}\`;`)
            await rows(root, restoredDump, true)

            for (const table of TABLES) {
                const checksums = await rows(root,
                    `CHECKSUM TABLE \`${SOURCE}\`.\`${table.name}\`, \`${RESTORED}\`.\`${table.name}\``)
                expect(String(checksums[0][1]), `${table.name} source checksum`)
                    .to.equal(String(checksums[1][1]))
                const sourceRows = await rows(source, `SELECT * FROM \`${table.name}\` ORDER BY 1`)
                const restoredRows = await rows({ ...root, database: RESTORED },
                    `SELECT * FROM \`${table.name}\` ORDER BY 1`)
                expect(sourceRows.map(row => row.map(normalized)), `${table.name} rows`)
                    .to.deep.equal(restoredRows.map(row => row.map(normalized)))
            }
        } finally {
            if (containerId && /^[a-f0-9]{12,64}$/.test(containerId)) {
                docker(['stop', containerId])
            }
        }
    })
})
