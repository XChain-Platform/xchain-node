'use strict'

const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

// Kept beside the command lock, where every command can see that a resize is unfinished.
function resizeJournalPath(stateDir) {
    return path.join(stateDir || path.join(os.homedir(), '.xchain-node'), 'db-pool-resize-journal.json')
}

// A resize that died between its two renames leaves no container under the database name, and
// creating one then would start the install image on the live datadir.
function assertNoUnfinishedResize(stateDir) {
    const journal = resizeJournalPath(stateDir)
    if (!fs.existsSync(journal)) return
    throw new Error(`An unfinished db-pool-resize left its journal at ${journal}. No database container is ` +
        'created until it is recovered: run the same db-pool-resize command again.')
}

function syncDirectory(dir) {
    const fd = fs.openSync(dir, 'r')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}

function writeJournal(file, journal) {
    const dir = path.dirname(file)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const temporary = `${file}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`
    const fd = fs.openSync(temporary, 'wx', 0o600)
    try {
        fs.writeFileSync(fd, JSON.stringify(journal) + '\n', 'utf8')
        fs.fsyncSync(fd)
    } finally {
        fs.closeSync(fd)
    }
    fs.renameSync(temporary, file)
    fs.chmodSync(file, 0o600)
    syncDirectory(dir)
}

function readJournal(file) {
    try {
        const journal = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!journal || journal.version !== 1 || !journal.old || !journal.replacement ||
            !Array.isArray(journal.writers) || !journal.originalRestartPolicy) {
            throw new Error('the resize journal has an unsupported or incomplete format')
        }
        return journal
    } catch (err) {
        if (err.code === 'ENOENT') return null
        throw err
    }
}

function archiveJournal(file, now) {
    const archived = `${file}.completed-${now}-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
    fs.renameSync(file, archived)
    syncDirectory(path.dirname(file))
    return archived
}

module.exports = { resizeJournalPath, assertNoUnfinishedResize, writeJournal, readJournal, archiveJournal }
