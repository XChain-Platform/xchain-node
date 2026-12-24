#!/usr/bin/env bash
#*********************************************************************
#
# Copyright © 2025-2026 Dankest, LLC
# Based on XChain Platform by Dankest, LLC - https://dankest.llc
#
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# This file is part of XChain Platform. Licensed under the GNU Affero
# General Public License v3.0 or later; see LICENSE.md. A commercial
# license (without AGPL source-disclosure terms) is available -
# contact legal@dankest.llc.
#
#*********************************************************************
# XChain DB backup -> off-site box. Dumps every XChain_* and xchain_hub_* (hub
# instance) database on this host, rsyncs the gzipped dumps to the backup box,
# then prunes old copies.
#
# Credential safety: the direct path sources the DB container's own root env.
# When that env is absent, the CLI resolver hands the password to docker by env
# name only, so the secret never reaches argv or any file this script writes.
# Resolver mode refuses unless this CLI resolves XCHAIN_DB_CONTAINER as its own
# database container. Use a CLI configured for that stack's NODE_PREFIX when
# backing up another prefix whose container has no root-password environment.
# Database names are allowlisted before they reach a shell, path or remote command.
#
# This is a DR backup, distinct from `xchain-node bootstrap create` (which
# exists to distribute signed auto-restore bootstraps to fresh installs).
# See the operator's backup/DR runbook for the full procedure, cron lines,
# and the restore drill.
set -euo pipefail

# --- config (override via env) ---
DB_CONTAINER="${XCHAIN_DB_CONTAINER:-xchain-node-database}"
STAGE_DIR="${XCHAIN_BACKUP_STAGE:-$HOME/xchain-backups}"
BACKUP_HOST="${XCHAIN_BACKUP_HOST:?set XCHAIN_BACKUP_HOST=user@backup-box}"
BACKUP_PATH="${XCHAIN_BACKUP_PATH:?set XCHAIN_BACKUP_PATH=/data/xchain-backups/$(hostname)}"
KEEP="${XCHAIN_BACKUP_KEEP:-7}"          # local + remote copies to retain per DB
if ! [[ $KEEP =~ ^[1-9][0-9]{0,4}$ ]]; then
  printf 'backup FAILED: XCHAIN_BACKUP_KEEP must be an integer from 1 through 99999, got %q\n' "$KEEP" >&2
  exit 1
fi
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

# Serialize the complete backup with database container maintenance. This uses
# util-linux flock directly, so it also works when the installed CLI predates
# the db-pool-resize command.
LOCK_WAIT="${XCHAIN_DATABASE_MAINTENANCE_LOCK_WAIT_SECONDS:-900}"
if ! [[ $LOCK_WAIT =~ ^[1-9][0-9]{0,4}$ ]]; then
  printf 'backup FAILED: XCHAIN_DATABASE_MAINTENANCE_LOCK_WAIT_SECONDS must be an integer from 1 through 99999, got %q\n' "$LOCK_WAIT" >&2
  exit 1
fi
LOCK_DIR="${XCHAIN_NODE_LOCK_DIR:-$HOME/.xchain-node}"
if command -v flock >/dev/null 2>&1; then
  mkdir -p "$LOCK_DIR"
  exec 9>"$LOCK_DIR/database-maintenance.lock"
  if ! flock -w "$LOCK_WAIT" 9; then
    echo "backup FAILED: database maintenance lock stayed held for $LOCK_WAIT s" >&2
    exit 1
  fi
else
  # db-pool-resize takes this lock through flock and cannot run without it, so there is nothing to wait for.
  echo "backup WARNING: flock is not installed, so this backup holds no database maintenance lock" >&2
fi

mkdir -p "$STAGE_DIR"

# Two DB access modes, auto-detected: a containerized MariaDB (dev/regtest
# installs) or the native-DB prod install, where root auth is unix-socket
# (no password exists in host argv or env in either mode).
DOCKER_INSPECT=""
DOCKER_INSPECT_STATUS=127
if command -v docker >/dev/null 2>&1; then
  set +e
  DOCKER_INSPECT="$(docker inspect --type container --format '{{.State.Running}}' "$DB_CONTAINER" 2>&1)"
  DOCKER_INSPECT_STATUS=$?
  set -e
fi
if [ "$DOCKER_INSPECT_STATUS" -eq 0 ] && [ "$DOCKER_INSPECT" = true ]; then
  if docker exec "$DB_CONTAINER" sh -c '[ -n "${MYSQL_ROOT_PASSWORD:-${MARIADB_ROOT_PASSWORD:-}}" ]'; then
    DB_MODE="container"
    db_query() { docker exec "$DB_CONTAINER" sh -c 'MYSQL_PWD="${MYSQL_ROOT_PASSWORD:-${MARIADB_ROOT_PASSWORD:-}}" mariadb -u root -N -e "'"$1"'"'; }
    db_dump()  { docker exec "$DB_CONTAINER" sh -c 'MYSQL_PWD="${MYSQL_ROOT_PASSWORD:-${MARIADB_ROOT_PASSWORD:-}}" mariadb-dump -u root --single-transaction --routines --triggers "$1"' sh "$1"; }
  else
    DB_MODE="container (resolver)"
    db_query() { printf '%s\n' "$1" | "${XCHAIN_NODE_BIN:-xchain-node}" db-root-run --expect-container "$DB_CONTAINER" query; }
    db_dump()  { "${XCHAIN_NODE_BIN:-xchain-node}" db-root-run --expect-container "$DB_CONTAINER" dump "$1"; }
  fi
elif [ "$DOCKER_INSPECT_STATUS" -eq 127 ] || { [ "$DOCKER_INSPECT_STATUS" -ne 0 ] && [[ "$DOCKER_INSPECT" == *"No such container"* || "$DOCKER_INSPECT" == *"No such object"* ]]; }; then
  if ! sudo -n mariadb -N -e 'SELECT 1' >/dev/null 2>&1; then
    echo "no $DB_CONTAINER container and no sudo socket-auth mariadb on $(hostname)" >&2
    exit 1
  fi
  DB_MODE="native"
  db_query() { sudo -n mariadb -N -e "$1"; }
  db_dump()  { sudo -n mariadb-dump --single-transaction --routines --triggers "$1"; }
else
  printf 'backup FAILED: cannot safely classify database container %s: %s\n' "$DB_CONTAINER" "$DOCKER_INSPECT" >&2
  exit 1
fi
echo "db mode: $DB_MODE"

# Discover XChain_* DBs, and the xchain_hub_* DBs that validator and service
# hubs keep under their own names.
# Run each listing outside a process substitution so a failed login aborts the
# backup instead of reading as an empty install.
if ! DB_LIST="$(db_query "SHOW DATABASES LIKE 'XChain\\_%'")"; then
  echo "backup FAILED: could not list XChain_* databases in $DB_MODE mode (root login or query failed)" >&2
  exit 1
fi
if ! HUB_DB_LIST="$(db_query "SHOW DATABASES LIKE 'xchain\\_hub\\_%'")"; then
  echo "backup FAILED: could not list xchain_hub_* databases in $DB_MODE mode (root login or query failed)" >&2
  exit 1
fi
# A case-insensitive server returns hub names under both patterns.
DB_LIST="$(printf '%s\n' "$DB_LIST" "$HUB_DB_LIST" | awk 'length && !seen[$0]++')"
DBS=()
[ -z "$DB_LIST" ] || mapfile -t DBS <<< "$DB_LIST"

[ "${#DBS[@]}" -gt 0 ] || { echo "no XChain_* databases or xchain_hub_* databases on $(hostname)"; exit 0; }

SAFE_RE='^[A-Za-z0-9_$]+$'
SAFE_DBS=()
UNSAFE_COUNT=0
for DB in "${DBS[@]}"; do
  if [[ $DB =~ $SAFE_RE ]]; then
    SAFE_DBS+=("$DB")
  else
    printf 'backup: REJECTED unsafe database name %q\n' "$DB" >&2
    ((UNSAFE_COUNT += 1))
  fi
done

PARTIAL=""
cleanup_partial() {
  if [ -n "$PARTIAL" ]; then
    rm -f -- "$PARTIAL"
  fi
}
trap cleanup_partial EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

for DB in "${SAFE_DBS[@]}"; do
  OUT="$STAGE_DIR/${DB}.${STAMP}.sql.gz"
  PARTIAL="$OUT.partial"
  echo "dumping $DB -> $OUT"
  # --single-transaction = consistent snapshot without locking.
  db_dump "$DB" | gzip > "$PARTIAL"
  mv -f -- "$PARTIAL" "$OUT"
  PARTIAL=""
done

# Ship to the backup box.
rsync -a --mkpath --exclude='*.partial' "$STAGE_DIR"/ "$BACKUP_HOST:$BACKUP_PATH"/

# Retention: keep the newest $KEEP per DB, locally and remotely.
for DB in "${SAFE_DBS[@]}"; do
  ls -1t "$STAGE_DIR/${DB}."*.sql.gz 2>/dev/null | tail -n +$((KEEP+1)) | xargs -r rm -f
  ssh "$BACKUP_HOST" \
    "ls -1t '$BACKUP_PATH/${DB}.'*.sql.gz 2>/dev/null | tail -n +$((KEEP+1)) | xargs -r rm -f"
done

if [ "$UNSAFE_COUNT" -gt 0 ]; then
  echo "backup INCOMPLETE: $UNSAFE_COUNT unsafe database name(s) rejected" >&2
  exit 1
fi
echo "backup complete: ${#SAFE_DBS[@]} db(s) -> $BACKUP_HOST:$BACKUP_PATH"
