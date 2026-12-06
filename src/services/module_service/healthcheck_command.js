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
 * XChain Node - Healthcheck Command
 ********************************************************************/

'use strict'

function shellQuote(value) {
    return "'" + String(value).replace(/'/g, "'\\''") + "'"
}

const READ_TEXT = 'const text=(await response.text()).slice(0,1500);'
const FAILED_HTTP = 'process.stdout.write("health probe failed: HTTP "+response.status+" "+text+"\\n")'
const FAILED_ERROR = 'process.stdout.write("health probe failed: "+error.message+"\\n")'
const KEY_FROM_STDIN = 'const key=require("fs").readFileSync(0,"utf8");if(key)options.headers["x-api-key"]=key;'
// Masks the key in an error message, since fetch quotes a header value it refuses.
const FAILED_KEYED_ERROR = 'const shown=key.trim()?String(error.message).split(key.trim()).join("[redacted]"):error.message;process.stdout.write("health probe failed: "+shown+"\\n")'

// Builds the request a node probe sends: argv[1] is the url and argv[2] the optional JSON body.
function requestScript(timeoutSeconds) {
    return `const url=process.argv[1],body=process.argv[2],options={signal:AbortSignal.timeout(${timeoutSeconds * 1000}),headers:{}};if(body!==undefined){options.method="POST";options.headers["Content-Type"]="application/json";options.body=body}`
}

// Sends the container env var authEnv names as x-api-key. A keyed probe skips wget, whose argv any
// host user can read in /proc, and lets node read the key on stdin from the shell's builtin
// printf, so no argv or `docker inspect` shows it; it exits 0 on a 2xx answer and 1 otherwise.
function healthcheckCommand({ url, postData, timeoutSeconds, authEnv }) {
    if (authEnv !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(authEnv)) throw new Error('invalid healthcheck auth env name: ' + authEnv)
    const probeArgs = ` ${shellQuote(url)}`
        + (postData === undefined ? '' : ` ${shellQuote(postData)}`)
    if (authEnv !== undefined) {
        const probe = requestScript(timeoutSeconds) + KEY_FROM_STDIN
            + `fetch(url,options).then(async response=>{${READ_TEXT}if(response.ok){process.stdout.write(text+"\\n");return}process.exitCode=1;${FAILED_HTTP}}).catch(error=>{process.exitCode=1;${FAILED_KEYED_ERROR}})`
        return `printf %s "$${authEnv}" | node -e ${shellQuote(probe)}${probeArgs} || exit 1`
    }
    const postOptions = postData === undefined
        ? ''
        : ` --post-data=${shellQuote(postData)} --header='Content-Type: application/json'`
    const diagnostic = requestScript(timeoutSeconds)
        + `fetch(url,options).then(async response=>{${READ_TEXT}${FAILED_HTTP}}).catch(error=>${FAILED_ERROR})`
    return `wget -T ${timeoutSeconds} -qO-${postOptions} ${url} || { node -e ${shellQuote(diagnostic)}${probeArgs}; exit 1; }`
}

module.exports = { healthcheckCommand }
