'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// Server-wide reads run through the database container's own mariadb client.

const SHOW_DATABASES_SQL = 'SHOW DATABASES'
const BUFFER_POOL_BYTES_SQL = 'SELECT @@global.innodb_buffer_pool_size'

module.exports = { SHOW_DATABASES_SQL, BUFFER_POOL_BYTES_SQL }
