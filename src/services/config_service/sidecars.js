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
 * Config Service Sidecars
 ********************************************************************/

'use strict'

let crypto, fs, path, readline, configDir, preferredSecretEnvName
let foldSecretEnvAliases, deprecatedSecretEnvNames, logger
const sidecarLock = require('./sidecar_lock')
const { withSidecarLock } = sidecarLock

function configure(dependencies) {
    ({ crypto, fs, path, readline, configDir, preferredSecretEnvName,
        foldSecretEnvAliases, deprecatedSecretEnvNames, logger } = dependencies)
    sidecarLock.configure({ crypto, fs, path })
}

// Replace a file via a flushed temp file and rename (as credentials.json), so a crash
// never leaves a torn sidecar whose missing keys the next load re-mints; symlinks survive.
function writeFileAtomic(filePath, data, mode) {
    let target = filePath
    try { target = fs.realpathSync(filePath) } catch { /* not created yet */ }
    const tmpName = '.' + path.basename(target) + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp'
    const tmpPath = path.join(path.dirname(target), tmpName)
    try {
        fs.writeFileSync(tmpPath, data, { mode, flag: 'wx', flush: true })
        fs.renameSync(tmpPath, target)
    } catch (err) {
        try { fs.unlinkSync(tmpPath) } catch { /* never created */ }
        throw err
    }
    try { fs.chmodSync(target, mode) } catch { /* best effort, as credentials.json */ }
}

// Append RPC credentials to the untracked sidecar unless migration requests replacement.
// Always force 0600 so no other local user can read the credentials.
function persistSidecarCreds(localFilePath, creds, options) {
    return withSidecarLock(localFilePath, () => writeSidecarUnlocked(localFilePath, creds, options))
}

// Read every KEY=VALUE in a sidecar, or {} when it does not exist.
function readSidecarEntriesSync(localFilePath) {
    const entries = {}
    if (!fs.existsSync(localFilePath)) return entries
    for (const rawLine of fs.readFileSync(localFilePath, "utf8").split(/\r?\n/)) {
        const line = stripBom(rawLine)
        const eqIndex = line.indexOf("=")
        if (eqIndex > 0) entries[line.substring(0, eqIndex)] = line.substring(eqIndex + 1)
    }
    return entries
}

// A key's value as the loader would resolve it: the redaction-safe alias wins when non-empty.
function resolvedSidecarValue(entries, key) {
    const alias = preferredSecretEnvName(key)
    if (alias && entries[alias]) return entries[alias]
    return entries[key]
}

function writeSidecarUnlocked(localFilePath, creds, { overwrite = false } = {}) {
    const body = Object.keys(creds).map(k => `${k}=${creds[k]}`).join("\n") + "\n"
    if (overwrite || !fs.existsSync(localFilePath)) {
        const dir = path.dirname(localFilePath)
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
        writeFileAtomic(localFilePath, body, 0o600)
    } else {
        const existing = String(fs.readFileSync(localFilePath, 'utf8'))
        const needsLeadingNewline = existing.length > 0 && !existing.endsWith('\n')
        writeFileAtomic(localFilePath, existing + (needsLeadingNewline ? '\n' : '') + body, 0o600)
    }
}

// Overlay only the supplied values, preserving every other sidecar key, and rewrite 0600.
function upsertSidecarValues(localFilePath, values) {
    return withSidecarLock(localFilePath, () => upsertSidecarUnlocked(localFilePath, values))
}

function upsertSidecarUnlocked(localFilePath, values) {
    const merged = readSidecarEntriesSync(localFilePath)
    for (const k in values) {
        // Preserve an existing legacy name, but otherwise write the redaction-safe alias.
        // Never create both names because foldSecretEnvAliases() rejects that ambiguity.
        const alias = preferredSecretEnvName(k)
        merged[alias && !(k in merged) ? alias : k] = values[k]
    }
    writeSidecarUnlocked(localFilePath, merged, { overwrite: true })
}

function adoptOrMintSidecarValues(localFilePath, keys, mint, isMissing = value => !value) {
    return withSidecarLock(localFilePath, () => {
        const onDisk = readSidecarEntriesSync(localFilePath)
        const values = {}, generated = {}
        for (const key of keys) {
            values[key] = resolvedSidecarValue(onDisk, key)
            if (isMissing(values[key])) generated[key] = values[key] = mint(key)
        }
        if (Object.keys(generated).length) upsertSidecarUnlocked(localFilePath, generated)
        return { values, generated }
    })
}
// Read one sidecar value, preferring a non-empty redaction-safe alias over its legacy name.
async function readSidecarValue(localFilePath, key) {
    if (!fs.existsSync(localFilePath)) return undefined
    const alias = preferredSecretEnvName(key)
    let legacyValue = undefined
    let aliasValue  = undefined
    const stream = fs.createReadStream(localFilePath)
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity })
    for await (const rawLine of rl) {
        const line = stripBom(rawLine)
        const eqIndex = line.indexOf("=")
        if (eqIndex <= 0) continue
        const lineKey = line.substring(0, eqIndex)
        if (lineKey === key) legacyValue = line.substring(eqIndex + 1)
        else if (alias && lineKey === alias) aliasValue = line.substring(eqIndex + 1)
    }
    if (aliasValue !== undefined && aliasValue !== '') return aliasValue
    return legacyValue
}

// Tell the operator, once per config load, which of their secret-bearing keys sit under a
// name automatic redaction does not match. Better to hear it from your own node
// than from a transcript that printed the value.
function warnDeprecatedSecretNames(config, filePath) {
    for (const { legacy, preferred } of deprecatedSecretEnvNames(config)) {
        logger.warn(`Warning: ${legacy} is a deprecated name that automatic secret redaction does not match; ` +
            `rename it to ${preferred} in ${filePath} (its value prints in full whenever the file is read)`)
    }
}

// Path of the shared hub sidecar. Not per coin/network: the hub is one service on the
// host and its credentials are shared by every stack that talks to it.
function hubSidecarPath() {
    return path.resolve(configDir, "hub.local")
}

// Generate the shared hub API key on first use and keep it in the 0600 hub sidecar.
// Never rotate an existing key because every hub client must retain the same value; a
// `known` key is stored instead of a new one. Return only path and generation status.
async function ensureHubApiKey(known) {
    const sidecarPath = hubSidecarPath()
    const existing = await readSidecarValue(sidecarPath, "HUB_API_KEY")
    if (existing) return { path: sidecarPath, generated: false }
    // 32 bytes: the strength the runbook told operators to mint by hand.
    upsertSidecarValues(sidecarPath, { HUB_API_KEY: known || crypto.randomBytes(32).toString('hex') })
    return { path: sidecarPath, generated: !known }
}

// Report presence without minting because adding a key would silently break keyless clients.
// Return only path and presence so callers cannot expose the key.
async function readHubApiKey() {
    const sidecarPath = hubSidecarPath()
    const existing = await readSidecarValue(sidecarPath, "HUB_API_KEY")
    return { path: sidecarPath, present: !!existing }
}

// Keep an explicit host value; otherwise share the sidecar value across every hub client.
// Never mint here because a standalone keyless install must remain keyless.
async function applyHubApiKeyFromSidecar(target) {
    if (target["HUB_API_KEY"] !== undefined && target["HUB_API_KEY"] !== "") return
    const key = await readSidecarValue(hubSidecarPath(), "HUB_API_KEY")
    if (key) target["HUB_API_KEY"] = key
}

// Keep resolved coin config paths inside configDir.
function coinConfigPaths(coin, network) {
    const configFilePath = path.resolve(configDir, `${coin}-${network}`)
    if (!configFilePath.startsWith(path.resolve(configDir) + path.sep) && configFilePath !== path.resolve(configDir)) {
        throw new Error('Config path traversal detected')
    }
    return { configFilePath, localFilePath: configFilePath + ".local" }
}

// Peel either order of credentials glued by old appenders, but ignore markers preceded
// by "_" or whitespace because those belong to another key or free text.
function peelGluedCredentials(value) {
    const marks = []
    for (const credKey of ["NODE_PASSWORD", "NODE_USER"]) {
        const needle = credKey + "="
        let from = 0
        for (;;) {
            const at = value.indexOf(needle, from)
            if (at < 0) break
            from = at + needle.length
            if (at > 0 && /[_\s]/.test(value[at - 1])) continue
            marks.push({ credKey, at })
            break
        }
    }
    if (!marks.length) return { cleanValue: value, credentials: {} }
    marks.sort((x, y) => x.at - y.at)
    const credentials = {}
    marks.forEach((m, i) => {
        const end = i + 1 < marks.length ? marks[i + 1].at : value.length
        credentials[m.credKey] = value.substring(m.at + m.credKey.length + 1, end)
    })
    return { cleanValue: value.substring(0, marks[0].at), credentials }
}

// A UTF-8 BOM (U+FEFF) saved at the head of a file by some editors survives readline and
// would glue itself to the first key, so that key no longer matches its name.
function stripBom(line) {
    return line.charCodeAt(0) === 0xFEFF ? line.slice(1) : line
}

function isCommentLine(line) {
    return line.trimStart().startsWith("#")
}

function readMainConfigLine(defaultConfig, rawLine) {
    const line = stripBom(rawLine)
    if (isCommentLine(line)) return false
    const eqIndex = line.indexOf("=")
    if (eqIndex <= 0) return false
    const key = line.substring(0, eqIndex)
    const peeled = peelGluedCredentials(line.substring(eqIndex + 1))
    let hasCredentials = false
    for (const credKey of Object.keys(peeled.credentials)) {
        defaultConfig[credKey] = peeled.credentials[credKey]
        hasCredentials = true
    }
    defaultConfig[key] = peeled.cleanValue
    return hasCredentials || key === "NODE_USER" || key === "NODE_PASSWORD" || key === "NODE_SECRET"
}

// Fold aliases within each file before merge, migration, or generation so ordinary
// sidecar precedence cannot look like conflicting names in one file.
function normalizeMainConfig(defaultConfig, configFilePath) {
    warnDeprecatedSecretNames(defaultConfig, configFilePath)
    foldSecretEnvAliases(defaultConfig)
}

function readSidecarConfigLine(sidecarConfig, rawLine) {
    const line = stripBom(rawLine)
    const eqIndex = line.indexOf("=")
    if (eqIndex > 0) sidecarConfig[line.substring(0, eqIndex)] = line.substring(eqIndex + 1)
}

function mergeSidecarConfig(defaultConfig, sidecarConfig, localFilePath) {
    // Sidecar credentials take precedence over stale values in the main config.
    warnDeprecatedSecretNames(sidecarConfig, localFilePath)
    Object.assign(defaultConfig, foldSecretEnvAliases(sidecarConfig))
}

function migrateMainCredentials(defaultConfig, configFilePath, localFilePath) {
    // Preserve existing sidecar values while removing legacy credentials from the main file.
    const creds = {}
    // A blank value is absent, as foldSecretEnvAliases treats it: copying it would
    // ship an empty RPC credential now and have the next load mint a second one.
    if (defaultConfig["NODE_USER"]) creds["NODE_USER"] = defaultConfig["NODE_USER"]
    if (defaultConfig["NODE_PASSWORD"]) creds["NODE_PASSWORD"] = defaultConfig["NODE_PASSWORD"]
    if (Object.keys(creds).length) upsertSidecarValues(localFilePath, creds)
    const lines = String(fs.readFileSync(configFilePath, "utf8")).split(/\r?\n/)
    if (lines[lines.length - 1] === "") lines.pop()
    const remaining = lines.flatMap((rawLine) => {
        const line = stripBom(rawLine)
        const eqIndex = line.indexOf("=")
        if (eqIndex <= 0 || isCommentLine(line)) return [line]
        const key = line.substring(0, eqIndex)
        if (["NODE_USER", "NODE_PASSWORD", "NODE_SECRET"].includes(key)) return []
        const peeled = peelGluedCredentials(line.substring(eqIndex + 1))
        return peeled.cleanValue === line.substring(eqIndex + 1) ? [line] : [`${key}=${peeled.cleanValue}`]
    })
    // Keep the main config's own permissions across the replace (it is not a 0600 file).
    let mode = 0o644
    try { mode = fs.statSync(configFilePath).mode & 0o777 } catch { /* not created yet */ }
    writeFileAtomic(configFilePath, remaining.length ? remaining.join("\n") + "\n" : "", mode)
}

// Mint under the sidecar lock after re-reading it: another loader may have minted and
// persisted since this one read the file, and its value is the one every later load
// will see, so adopt it instead of keeping a private credential that never lands.
function generateRpcCredentials(defaultConfig, localFilePath) {
    // Generate each missing credential independently so partial sidecars never use defaults.
    if (defaultConfig["NODE_USER"] && defaultConfig["NODE_PASSWORD"]) return
    withSidecarLock(localFilePath, () => mintRpcCredentialsUnlocked(defaultConfig, localFilePath))
}

function mintRpcCredentialsUnlocked(defaultConfig, localFilePath) {
    const onDisk = readSidecarEntriesSync(localFilePath)
    for (const key of ["NODE_USER", "NODE_PASSWORD"]) {
        const persisted = resolvedSidecarValue(onDisk, key)
        if (!defaultConfig[key] && persisted) defaultConfig[key] = persisted
    }
    const generated = {}
    // Blank counts as missing (same rule as the alias fold), so a blank credential is never used.
    if (!defaultConfig["NODE_USER"]) {
        generated["NODE_USER"] = defaultConfig["NODE_USER"] = crypto.randomBytes(12).toString('hex')
    }
    if (!defaultConfig["NODE_PASSWORD"]) {
        // Alias folding already proved both password names absent, so write the safe name.
        const value = crypto.randomBytes(24).toString('hex')
        defaultConfig["NODE_PASSWORD"] = value
        generated[preferredSecretEnvName("NODE_PASSWORD")] = value
    }
    // Upsert, not append: a blank NODE_SECRET/NODE_USER line already on disk is replaced in place.
    if (Object.keys(generated).length) upsertSidecarUnlocked(localFilePath, generated)
}

module.exports = {
    configure, persistSidecarCreds, upsertSidecarValues, adoptOrMintSidecarValues, readSidecarValue,
    warnDeprecatedSecretNames, hubSidecarPath, ensureHubApiKey, readHubApiKey,
    applyHubApiKeyFromSidecar, coinConfigPaths, readMainConfigLine, normalizeMainConfig,
    readSidecarConfigLine, mergeSidecarConfig, migrateMainCredentials, generateRpcCredentials
}
