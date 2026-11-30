#!/usr/bin/env bash
# Restores an encrypted backup into a SEPARATE database (default: pharmagreen_restore) to test it, never over production
# unless TARGET_DB=pharmagreen is set explicitly (stop the api and worker first, see docs/RUNBOOK.md).
#   infra/restore.sh infra/backups/pharmagreen-20261201-021500.sql.gz.enc
set -euo pipefail
cd "$(dirname "$0")"
set -a; source ./.env; set +a
FILE="${1:?Usage : infra/restore.sh <fichier .sql.gz.enc>}"
TARGET_DB="${TARGET_DB:-pharmagreen_restore}"
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE manquant dans infra/.env}"
docker compose exec -T postgres psql -U pharmagreen -d postgres -v ON_ERROR_STOP=1 -c "drop database if exists \"$TARGET_DB\"" -c "create database \"$TARGET_DB\""
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$(cd - >/dev/null; realpath "$FILE")" \
  | gunzip \
  | docker compose exec -T postgres pg_restore -U pharmagreen -d "$TARGET_DB" --no-owner --exit-on-error
COUNT=$(docker compose exec -T postgres psql -U pharmagreen -d "$TARGET_DB" -tAc "select count(*) from organizations")
echo "Restauration OK dans « $TARGET_DB » : $COUNT officines."
