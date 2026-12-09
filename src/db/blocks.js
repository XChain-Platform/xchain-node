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
 *
 * XChain Node - the `blocks` table of a decoder or indexer database
 *
 * This read asks whether a database this CLI does not own holds anything at
 * all. The caller supplies the runner, because the same question is asked over
 * a docker exec and over a native connection.
 *
 ********************************************************************/

/** How many block rows the database holds. Zero rows is what "fresh" means. */
function rowCountSql(dbName) {
    return `SELECT COUNT(*) FROM \`${dbName}\`.blocks`
}

module.exports = { rowCountSql }
