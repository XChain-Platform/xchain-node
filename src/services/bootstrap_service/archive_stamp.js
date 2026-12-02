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
 **********************************************************************/

'use strict'

const path = require('path')

const ARCHIVE_STAMP_RE = /(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/

function archiveStampMatch(fileName) {
    return ARCHIVE_STAMP_RE.exec(path.basename(String(fileName || '')))
}

function parseArchiveStampMs(fileName) {
    const stamp = archiveStampMatch(fileName)
    if (!stamp) return null
    const [y, mo, d, h, mi, s] = stamp.slice(1).map(Number)
    const published = Date.UTC(y, mo - 1, d, h, mi, s)
    const back = new Date(published)
    const exact = Number.isFinite(published)
        && back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d
        && back.getUTCHours() === h && back.getUTCMinutes() === mi && back.getUTCSeconds() === s
    return exact ? published : null
}

module.exports = { archiveStampMatch, parseArchiveStampMs }
