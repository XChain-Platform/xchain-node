'use strict'
// The DR backup script must fail closed: a database listing that cannot
// authenticate is an error, never a "nothing to back up" success.
// Only docker/rsync/ssh/sudo are faked, via a stub PATH.

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const { expect } = require('chai')

const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'xchain-backup.sh')

const DOCKER_STUB = `#!/usr/bin/env bash
if [ "$1" = "inspect" ]; then
  if [ "$FAKE_MODE" = "inspectdenied" ]; then echo 'permission denied' >&2; exit 1; fi
  if [ "$FAKE_MODE" = "stopped" ]; then echo false; exit 0; fi
  echo true; exit 0
fi
if [ "$1" = "exec" ]; then
  cmd="$5"
  if [[ "$cmd" = *MYSQL_ROOT_PASSWORD* ]] && [[ "$cmd" != *mariadb* ]]; then
    case "$FAKE_MODE" in resolver|resolverfail|resolverdenied) exit 1 ;; *) exit 0 ;; esac
  fi
  if [[ "$cmd" = *mariadb-dump* ]]; then
    printf 'docker-dump-script=%s\ndocker-dump-name=%s\n' "$cmd" "$7" >> "$CALL_LOG"
    if [ "$FAKE_MODE" = "dumpfail" ] && [ "$7" = "XChain_B" ]; then echo '-- partial'; exit 2; fi
    printf '%s\n' '-- dump' '-- Dump completed'
    exit 0
  fi
  case "$FAKE_MODE" in
    denied) echo "ERROR 1045 (28000): Access denied for user 'root'@'localhost' (using password: NO)" >&2; exit 1 ;;
    empty) exit 0 ;;
    ok|dumpfail) printf 'XChain_A\\nXChain_B\\n'; exit 0 ;;
    hostile) printf "%s\\n" "XChain_A" "XChain_x;touch PWNED;_HubMirror" "XChain_y'z_HubMirror"; exit 0 ;;
  esac
fi
exit 1
`

const XCHAIN_NODE_STUB = `#!/usr/bin/env bash
printf 'xchain-argv:' >> "$CALL_LOG"
printf '<%s>' "$@" >> "$CALL_LOG"
printf '\n' >> "$CALL_LOG"
if [ "$1" != "db-root-run" ]; then exit 64; fi
if [ "$2" = "--expect-container" ]; then
  if [ "$3" != "\${FAKE_CLI_DB_CONTAINER:-fake-db}" ]; then
    echo "db-root-run failed: container mismatch" >&2
    exit 65
  fi
  shift 2
fi
if [ "$2" = "query" ]; then
  input="$(cat)"
  printf 'xchain-stdin:%s\n' "$input" >> "$CALL_LOG"
  if [ "$FAKE_MODE" = "resolverdenied" ]; then exit 2; fi
  printf 'XChain_A\nXChain_B\n'
  exit 0
fi
if [ "$2" = "dump" ]; then
  if [ "$FAKE_MODE" = "resolverfail" ] && [ "$3" = "XChain_B" ]; then
    echo '-- partial'
    exit 2
  fi
  printf '%s\n' '-- dump' '-- Dump completed'
  exit 0
fi
exit 64
`

const RSYNC_STUB = `#!/usr/bin/env bash
printf 'rsync:%s\n' "$*" >> "$CALL_LOG"
exit 0
`

const SSH_STUB = `#!/usr/bin/env bash
printf 'ssh:%s\n' "$*" >> "$CALL_LOG"
exit 0
`

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xcbackup-'))
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'docker'), DOCKER_STUB, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'xchain-node'), XCHAIN_NODE_STUB, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'rsync'), RSYNC_STUB, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'ssh'), SSH_STUB, { mode: 0o755 })
  fs.writeFileSync(path.join(bin, 'sudo'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const stage = path.join(dir, 'stage')
  return { dir, bin, stage, callLog: path.join(dir, 'calls.log') }
}

function listFiles(root, relative = '') {
  if (!fs.existsSync(root)) return []
  return fs.readdirSync(root, { withFileTypes: true }).flatMap(entry => {
    const next = path.join(root, entry.name)
    const label = path.join(relative, entry.name)
    return entry.isDirectory() ? listFiles(next, label) : [label]
  })
}

function run(mode, { env = {}, seed } = {}) {
  const t = setup()
  if (seed) {
    fs.mkdirSync(t.stage, { recursive: true })
    seed(t.stage)
  }
  const r = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: `${t.bin}:${process.env.PATH}`,
      HOME: t.dir,
      FAKE_MODE: mode,
      CALL_LOG: t.callLog,
      FAKE_CLI_DB_CONTAINER: 'fake-db',
      XCHAIN_DB_CONTAINER: 'fake-db',
      XCHAIN_BACKUP_STAGE: t.stage,
      XCHAIN_BACKUP_HOST: 'x@backup.invalid',
      XCHAIN_BACKUP_PATH: '/nonexistent',
      ...env,
    },
  })
  const files = fs.existsSync(t.stage) ? fs.readdirSync(t.stage) : []
  const calls = fs.existsSync(t.callLog) ? fs.readFileSync(t.callLog, 'utf8') : ''
  const allFiles = listFiles(t.dir)
  fs.rmSync(t.dir, { recursive: true, force: true })
  return { r, files, calls, allFiles }
}

function registerResolverTests() {
  it('uses the shared root resolver when the container has no root password env', function () {
    const { r, files, calls } = run('resolver')
    expect(r.status).to.equal(0)
    expect(r.stdout).to.contain('db mode: container (resolver)')
    expect(files.filter(f => f.endsWith('.sql.gz'))).to.have.length(2)
    expect(calls).to.include('xchain-argv:<db-root-run><--expect-container><fake-db><dump><XChain_A>')
    expect(calls).to.include('xchain-argv:<db-root-run><--expect-container><fake-db><dump><XChain_B>')
    expect(calls).to.include("xchain-stdin:SHOW DATABASES LIKE 'XChain\\_%'")
    expect(calls.match(/^xchain-argv:.*$/gm).join('\n')).to.not.include('SHOW DATABASES')
  })

  it('fails closed without a partial when the shared root resolver dump fails', function () {
    const { r, files, calls } = run('resolverfail')
    expect(r.status).to.not.equal(0)
    expect(files.some(f => /^XChain_B\..*\.sql\.gz$/.test(f))).to.equal(false)
    expect(files.some(f => f.endsWith('.partial'))).to.equal(false)
    expect(calls).to.not.match(/^(?:rsync|ssh):/m)
  })

  it('keeps the backup FAILED diagnostic when the resolver cannot list databases', function () {
    const { r, files } = run('resolverdenied')
    expect(r.status).to.not.equal(0)
    expect(r.stderr).to.include('backup FAILED: could not list XChain_* databases')
    expect(files).to.have.length(0)
  })

  it('fails before staging or shipping when the resolver owns another container', function () {
    const { r, files, calls } = run('resolver', { env: { XCHAIN_DB_CONTAINER: 'other-db' } })
    expect(r.status).to.not.equal(0)
    expect(r.stderr).to.include('container mismatch')
    expect(r.stderr).to.include('backup FAILED: could not list XChain_* databases')
    expect(files).to.have.length(0)
    expect(calls).to.not.match(/^(?:rsync|ssh):/m)
  })
}

describe('xchain-backup.sh fail-closed', function () {
  it('does not fall through to native mode when inspect is denied', function () {
    const { r, calls } = run('inspectdenied')
    expect(r.status).to.not.equal(0)
    expect(r.stderr).to.include('backup FAILED')
    expect(r.stderr).to.include('permission denied')
    expect(calls).to.not.match(/^(?:rsync|ssh):/m)
  })

  it('fails when the configured database container is stopped', function () {
    const { r, calls } = run('stopped')
    expect(r.status).to.not.equal(0)
    expect(r.stderr).to.include('backup FAILED')
    expect(r.stderr).to.include('false')
    expect(calls).to.not.match(/^(?:rsync|ssh):/m)
  })
})

describe('xchain-backup.sh fail-closed behaviors', function () {
  it('exits non-zero and names the listing failure when root cannot log in', function () {
    const { r, files } = run('denied')
    expect(r.status).to.not.equal(0)
    expect(r.stderr).to.match(/listing|ERROR 1045/i)
    expect(r.stdout).to.not.contain('no XChain_* databases')
    expect(files).to.have.length(0)
  })

  it('dumps every database and reports success when the listing works', function () {
    const { r, files, calls } = run('ok')
    expect(r.status).to.equal(0)
    expect(files.filter(f => f.endsWith('.sql.gz'))).to.have.length(2)
    expect(r.stdout).to.contain('backup complete: 2 db(s)')
    expect(calls).to.include('--exclude=*.partial')
    expect(calls).to.not.include('xchain-argv:')
  })

  registerResolverTests()

  it('passes each safe database name as one shell argument instead of script text', function () {
    const { calls } = run('ok')
    const lines = calls.trim().split('\n')
    const scripts = lines.filter(line => line.startsWith('docker-dump-script='))
    const names = lines.filter(line => line.startsWith('docker-dump-name='))
    expect(scripts).to.have.length(2)
    expect(scripts.every(line => !line.includes('XChain_'))).to.equal(true)
    expect(names).to.deep.equal(['docker-dump-name=XChain_A', 'docker-dump-name=XChain_B'])
  })

  it('leaves no failed dump or partial when mariadb-dump fails', function () {
    const { r, files, calls } = run('dumpfail')
    expect(r.status).to.not.equal(0)
    expect(files.some(f => /^XChain_B\..*\.sql\.gz$/.test(f))).to.equal(false)
    expect(files.some(f => f.endsWith('.partial'))).to.equal(false)
    expect(calls).to.not.match(/^(?:rsync|ssh):/m)
  })


  it('rejects hostile database names without passing them to dump or transfer commands', function () {
    const { r, files, calls, allFiles } = run('hostile')
    expect(r.status).to.not.equal(0)
    expect((r.stderr.match(/REJECTED/g) || [])).to.have.length(2)
    expect(r.stderr).to.contain('backup INCOMPLETE: 2 unsafe database name(s) rejected')
    expect(r.stdout).to.not.contain('backup complete')
    expect(files.filter(f => f.endsWith('.sql.gz'))).to.have.length(1)
    expect(files[0]).to.match(/^XChain_A\./)
    expect(allFiles.some(file => path.basename(file) === 'PWNED')).to.equal(false)
    expect(calls).to.not.match(/;touch|y'z/)
  })

  it('still exits 0 on a genuinely empty install', function () {
    const { r, files } = run('empty')
    expect(r.status).to.equal(0)
    expect(r.stdout).to.contain('no XChain_* databases')
    expect(files).to.have.length(0)
  })
})

describe('xchain-backup.sh retention', function () {
  for (const keep of ['0', 'abc', '18446744073709551615', '18446744073709551616']) {
    it(`refuses XCHAIN_BACKUP_KEEP=${keep} before touching backups`, function () {
      const seeded = ['XChain_A.20260101T000000Z.sql.gz', 'XChain_A.20260102T000000Z.sql.gz']
      const { r, files, calls } = run('ok', {
        env: { XCHAIN_BACKUP_KEEP: keep },
        seed: stage => seeded.forEach(name => fs.writeFileSync(path.join(stage, name), 'saved'))
      })
      expect(r.status).to.not.equal(0)
      expect(r.stderr).to.include('XCHAIN_BACKUP_KEEP')
      expect(r.stdout).to.not.include('backup complete')
      expect(calls).to.equal('')
      expect(files.sort()).to.deep.equal(seeded)
    })
  }

  it('uses the default retention depth of seven', function () {
    const { r, calls } = run('ok')
    expect(r.status).to.equal(0)
    expect(calls).to.include('tail -n +8')
  })
})
