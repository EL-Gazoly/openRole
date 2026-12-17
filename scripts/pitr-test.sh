#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

NET=openrole-ha_default
ARCHIVE_VOL=openrole-ha_archive
RESTORE_VOL=openrole-pitr-restore
STAMP=$(date +%s)
BASE_DIR=base-$STAMP

primary_sql() {
  docker run --rm --network $NET -e PGPASSWORD=openrole_dev postgres:17 \
    psql -h haproxy -p 5000 -U openrole -d openrole -Atq -v ON_ERROR_STOP=1 -c "$1"
}
now_ms() { python3 -c 'import time; print(int(time.time()*1000))'; }

primary_sql "DROP TABLE IF EXISTS pitr_test; CREATE TABLE pitr_test (id int PRIMARY KEY, batch text)"
primary_sql "INSERT INTO pitr_test SELECT g, 'before-backup' FROM generate_series(1, 1000) g"

docker run --rm --network $NET -v $ARCHIVE_VOL:/archive -e PGPASSWORD=replicator_dev postgres:17 \
  pg_basebackup -h haproxy -p 5000 -U replicator -D /archive/$BASE_DIR -X stream -c fast
echo "base backup taken: $BASE_DIR"

primary_sql "INSERT INTO pitr_test SELECT g, 'after-backup' FROM generate_series(1001, 2000) g"
sleep 2
TARGET=$(primary_sql "SELECT to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'")
sleep 2
echo "recovery target: $TARGET"

primary_sql "DROP TABLE pitr_test"
docker run --rm --network $NET -e PGPASSWORD=postgres_dev postgres:17 \
  psql -h haproxy -p 5000 -U postgres -Atq -c "SELECT pg_switch_wal()" > /dev/null
sleep 5
echo "table dropped on the live cluster"

docker volume rm -f $RESTORE_VOL > /dev/null
START=$(now_ms)
docker run --rm -v $ARCHIVE_VOL:/archive -v $RESTORE_VOL:/restore postgres:17 bash -c "
  cp -a /archive/$BASE_DIR/. /restore/
  touch /restore/recovery.signal
  {
    echo \"restore_command = 'cp /archive/%f %p'\"
    echo \"recovery_target_time = '$TARGET'\"
    echo \"recovery_target_action = 'promote'\"
    echo \"archive_mode = 'off'\"
    echo \"hba_file = '/restore/pg_hba.conf'\"
    echo \"ident_file = '/restore/pg_ident.conf'\"
  } >> /restore/postgresql.auto.conf
  chown -R postgres:postgres /restore
  chmod 700 /restore
"

docker rm -f openrole-pitr > /dev/null 2>&1 || true
docker run -d --name openrole-pitr -v $ARCHIVE_VOL:/archive -v $RESTORE_VOL:/restore \
  -e PGDATA=/restore postgres:17 > /dev/null

for i in $(seq 1 60); do
  if docker exec -u postgres openrole-pitr psql -U postgres -Atqc "SELECT NOT pg_is_in_recovery()" 2>/dev/null | grep -q t; then
    break
  fi
  sleep 1
done
END=$(now_ms)

ROWS=$(docker exec -u postgres openrole-pitr psql -d openrole -U postgres -Atqc "SELECT count(*) FROM pitr_test")
BATCHES=$(docker exec -u postgres openrole-pitr psql -d openrole -U postgres -Atqc "SELECT string_agg(DISTINCT batch, ',') FROM pitr_test")
echo "restored rows: $ROWS (batches: $BATCHES)"
echo "restore time: $((END - START)) ms"

docker rm -f openrole-pitr > /dev/null
docker volume rm -f $RESTORE_VOL > /dev/null
