'use strict'

// Copyright © 2025-2026 Dankest, LLC
// SPDX-License-Identifier: AGPL-3.0-or-later

// A PATH holding the stubs and the tools the backup script calls, but no flock, as on a host without util-linux.

const fs = require('fs')
const path = require('path')

const TOOLS = ['bash', 'env', 'date', 'mkdir', 'gzip', 'mv', 'rm', 'awk', 'ls', 'tail', 'xargs', 'hostname', 'cat']

module.exports = function pathWithoutFlock(bin) {
  fs.rmSync(path.join(bin, 'flock'))
  const tools = path.join(path.dirname(bin), 'tools')
  fs.mkdirSync(tools)
  for (const name of TOOLS) {
    const found = process.env.PATH.split(path.delimiter).map(dir => path.join(dir, name)).find(file => fs.existsSync(file))
    if (found) fs.symlinkSync(found, path.join(tools, name))
  }
  return `${bin}${path.delimiter}${tools}`
}
