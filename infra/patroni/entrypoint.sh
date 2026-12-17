#!/bin/bash
set -e
mkdir -p "$PATRONI_POSTGRESQL_DATA_DIR" /archive
chown -R postgres:postgres "$PATRONI_POSTGRESQL_DATA_DIR" /archive
chmod 700 "$PATRONI_POSTGRESQL_DATA_DIR"
exec gosu postgres /opt/patroni/bin/patroni /etc/patroni.yml
