#!/bin/bash
# Worker branché sur la base en ligne (Supabase, ADR 0017/0018), depuis une machine qui a le .env du projet.
# Mêmes connecteurs et même MASTER_KEY ; seule la base change (SUPABASE_DATABASE_URL du .env, pooler en mode session).
# Usage : bash scripts/worker-supabase.sh   (Ctrl-C pour arrêter)
cd "$(dirname "$0")/.." || exit 1
export PATH="$HOME/.local/node/bin:$PATH"
SUPA=$(grep -E '^SUPABASE_DATABASE_URL=' .env | head -1 | cut -d= -f2-)
[ -z "$SUPA" ] && { echo "SUPABASE_DATABASE_URL absent du .env"; exit 1; }
# Supabase session pooler: 15 clients in all, shared with the website. Worker = 4 (app) + 3 (pg-boss).
export DATABASE_URL="$SUPA" PG_POOL_MAX=4 PGBOSS_POOL_MAX=3
echo "Worker → Supabase (base en ligne). Ctrl-C deux fois pour arrêter."
# Restarts by itself after a crash or a lost network (e.g. the Mac woke up from sleep).
while true; do
  (cd apps/worker && pnpm exec tsx --env-file=../../.env src/worker.ts)
  code=$?
  echo "[$(date '+%H:%M:%S')] Worker arrêté (code $code) : redémarrage dans 30 s… (Ctrl-C pour quitter)"
  sleep 30 || exit 0
done
