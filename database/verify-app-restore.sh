#!/bin/sh
set -eu

archive=${1:-}
case "$archive" in
  */*|*\\*|''|.*) echo 'Provide a backup filename without a path.' >&2; exit 2 ;;
  app-*.dump) ;;
  *) echo 'Provide an application backup filename.' >&2; exit 2 ;;
esac
source="/backups/$archive"
if [ ! -f "$source" ]; then
  echo 'Backup file unavailable.' >&2
  exit 2
fi

# Own only the scratch database created by this invocation. Never restore over the source.
stamp=$(date -u +%Y%m%d%H%M%S)
suffix=$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')
scratch="qp_verify_${stamp}_${suffix}"
createdb "$scratch"
cleanup() { dropdb --if-exists "$scratch"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

pg_restore --exit-on-error --single-transaction --no-owner --no-privileges --dbname="$scratch" "$source"
psql --dbname="$scratch" --no-psqlrc --set=ON_ERROR_STOP=1 <<'SQL'
DO $verify$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.accounts WHERE role = 'admin') THEN
    RAISE EXCEPTION 'Restored database has no administrator';
  END IF;
  IF EXISTS (SELECT 1 FROM app.sessions) OR EXISTS (SELECT 1 FROM app.password_recovery) THEN
    RAISE EXCEPTION 'Backup unexpectedly included sessions or recovery tokens';
  END IF;
END
$verify$;
SELECT
  (SELECT count(*) FROM app.accounts) AS accounts,
  (SELECT count(*) FROM app.audit_events) AS audit_events;
SQL
printf 'Restore verified in scratch database %s.\n' "$scratch"
