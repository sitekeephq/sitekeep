#!/usr/bin/env bash
# Report a nightly backup run to Administration → System Status (#196). The app reads
# /data/backup-status.json from its data volume; no file means "no schedule".
#   backup-status.sh ok   <dump dir> [name pattern]   after a good dump; counts the matching dumps kept
#   backup-status.sh fail <message>                   after a failed run; the last success is kept
# BACKUP_SCHEDULE (e.g. "02:30 UTC") is shown as the run time. Called by deploy/backup-db.sh and by the
# live server's /usr/local/bin/db-backup.sh.
set -uo pipefail
VOLUME=${CDE_DATA_VOLUME:-7d-cde-data}
mp=$(docker volume inspect -f '{{.Mountpoint}}' "$VOLUME" 2>/dev/null) || { echo "backup-status: no volume $VOLUME" >&2; exit 0; }
file=$mp/backup-status.json
now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
prev=$(sed -n 's/.*"lastSuccessAt": *"\([^"]*\)".*/\1/p' "$file" 2>/dev/null || true)
case "${1:-}" in
  ok)
    copies=$(find "${2:?dump dir}" -maxdepth 1 -type f -name "${3:-*}" 2>/dev/null | wc -l | tr -d ' ')
    last=$now err="" ;;
  fail)
    copies=null last=$prev err=$(printf '%s' "${2:-backup failed}" | tr -d '"\\' | head -c 300) ;;
  *) echo "usage: backup-status.sh ok <dir> [pattern] | fail <message>" >&2; exit 2 ;;
esac
printf '{"lastSuccessAt": "%s", "lastError": "%s", "schedule": "%s", "copies": %s, "reportedAt": "%s"}\n' \
  "$last" "$err" "${BACKUP_SCHEDULE:-}" "$copies" "$now" > "$file.part" && chmod 644 "$file.part" && mv "$file.part" "$file"
