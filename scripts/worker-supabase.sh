#!/bin/bash
# Worker branché sur la base en ligne (Supabase, ADR 0017/0018), depuis une machine qui a le .env du projet.
# Mêmes connecteurs et même MASTER_KEY ; seule la base change (SUPABASE_DATABASE_URL du .env, pooler en mode session).
# Usage : bash scripts/worker-supabase.sh   (Ctrl-C pour arrêter)
cd "$(dirname "$0")/.." || exit 1
export PATH="$HOME/.local/node/bin:$PATH"
SUPA=$(grep -E '^SUPABASE_DATABASE_URL=' .env | head -1 | cut -d= -f2-)
[ -z "$SUPA" ] && { echo "SUPABASE_DATABASE_URL absent du .env"; exit 1; }
export DATABASE_URL="$SUPA" PG_POOL_MAX=5
echo "Worker → Supabase (base en ligne). Ctrl-C pour arrêter."
exec pnpm dev:worker
