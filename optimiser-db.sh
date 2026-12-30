#!/bin/bash
set -e

# ── À adapter à votre installation (mêmes valeurs que backup.sh) ──
APP_DIR="$HOME/atelier-sav"
DB_FILE="$APP_DIR/server/atelier-sav.db"
PM2_APP_NAME="atelier-sav"
# ────────────────────────────────────────────────────────────────
#
# Maintenance de la base de données (à lancer de temps en temps, par exemple
# une fois par mois, de préférence en dehors des heures d'ouverture) :
#   1. sauvegarde de sécurité (./backup.sh)
#   2. vérification de l'intégrité de la base
#   3. compactage (VACUUM) : récupère l'espace des fiches supprimées
#   4. mise à jour des statistiques d'optimisation
# L'application est arrêtée quelques secondes pendant l'opération.

if [ ! -f "$DB_FILE" ]; then
  echo "Erreur : base de données introuvable ($DB_FILE)"
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "→ Sauvegarde de sécurité..."
"$SCRIPT_DIR/backup.sh" | head -n 1

echo "→ Arrêt de l'application..."
pm2 stop "$PM2_APP_NAME" > /dev/null 2>&1 || true

# Quoi qu'il arrive, on redémarre l'application à la fin.
trap 'echo "→ Redémarrage de l'"'"'application..."; pm2 restart "$PM2_APP_NAME" > /dev/null 2>&1 || true' EXIT

SIZE_BEFORE=$(stat -c %s "$DB_FILE")

echo "→ Vérification de l'intégrité..."
RESULT=$(sqlite3 "$DB_FILE" "PRAGMA integrity_check;")
if [ "$RESULT" != "ok" ]; then
  echo "⚠️  La base signale un problème :"
  echo "$RESULT"
  echo "Aucune modification n'a été faite. Restaurez une sauvegarde avec ./restore.sh si besoin."
  exit 1
fi
echo "  Intégrité : ok"

echo "→ Compactage..."
sqlite3 "$DB_FILE" "PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA optimize; ANALYZE;"

SIZE_AFTER=$(stat -c %s "$DB_FILE")
COUNT=$(sqlite3 "$DB_FILE" "SELECT COUNT(*) FROM storage WHERE key LIKE 'sav:ticket:%';")

echo ""
echo "✓ Terminé."
echo "  Fiches en base : $COUNT"
echo "  Taille avant   : $((SIZE_BEFORE / 1024)) Ko"
echo "  Taille après   : $((SIZE_AFTER / 1024)) Ko"
