#!/bin/sh
set -eu
umask 077

backup_dir=/backups

backup() (
  temporary=$(mktemp "$backup_dir/.app-XXXXXXXX") || exit 1
  trap 'rm -f "$temporary"' EXIT
  trap 'exit 1' HUP INT TERM
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  suffix=${temporary##*-}
  archive="$backup_dir/app-$stamp-$suffix.dump"

  pg_dump --format=custom --schema=app --no-owner --no-privileges \
    --exclude-table-data=app.sessions --exclude-table-data=app.password_recovery \
    --file="$temporary" || exit 1
  pg_restore --list "$temporary" >/dev/null || exit 1
  mv "$temporary" "$archive" || exit 1
  printf 'Application backup created: %s\n' "${archive##*/}"
)

case "${1:-}" in
  once)
    backup
    ;;
  schedule)
    while true; do
      started=$(date +%s)
      if backup; then
        find "$backup_dir" -maxdepth 1 -type f -name 'app-*.dump' -mtime +6 -delete ||
          echo 'Backup retention cleanup failed.' >&2
        remaining=$((86400 - ($(date +%s) - started)))
        if [ "$remaining" -gt 0 ]; then sleep "$remaining"; fi
      else
        echo 'Application backup failed. Retrying in 60 seconds.' >&2
        sleep 60
      fi
    done
    ;;
  *)
    echo 'Usage: backup-app.sh once | schedule' >&2
    exit 2
    ;;
esac
