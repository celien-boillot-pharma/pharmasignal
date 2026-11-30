#!/usr/bin/env bash
# Daily encrypted database backup (CLAUDE.md §11). Run by cron on the server, e.g.:
#   15 2 * * * cd /opt/pharmagreen-signals && infra/backup.sh >> /var/log/pharmagreen-backup.log 2>&1
# Encryption: AES-256 (openssl, PBKDF2) with BACKUP_PASSPHRASE from infra/.env. Keep the passphrase OUTSIDE the server too.
set -euo pipefail
cd "$(dirname "$0")"
set -a; source ./.env; set +a
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE manquant dans infra/.env}"
DEST="${BACKUP_DIR:-./backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
mkdir -p "$DEST"
FILE="$DEST/pharmagreen-$(date -u +%Y%m%d-%H%M%S).sql.gz.enc"
docker compose exec -T postgres pg_dump -U pharmagreen -d pharmagreen --format=custom --no-owner \
  | gzip -9 \
  | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -out "$FILE"
chmod 600 "$FILE"
SIZE=$(du -h "$FILE" | cut -f1)
find "$DEST" -name 'pharmagreen-*.sql.gz.enc' -mtime "+$KEEP_DAYS" -delete
echo "$(date -u +%FT%TZ) sauvegarde OK : $FILE ($SIZE), rétention $KEEP_DAYS jours"
