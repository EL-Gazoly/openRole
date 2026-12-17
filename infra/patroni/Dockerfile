FROM postgres:17

RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv python3-pip gosu curl \
    && python3 -m venv /opt/patroni \
    && /opt/patroni/bin/pip install --no-cache-dir "patroni[etcd3]" "psycopg[binary]" \
    && rm -rf /var/lib/apt/lists/*

COPY patroni.yml /etc/patroni.yml
COPY entrypoint.sh /entrypoint.sh
COPY post_bootstrap.sh /post_bootstrap.sh
COPY archive.sh /usr/local/bin/archive.sh
RUN chmod +x /entrypoint.sh /post_bootstrap.sh /usr/local/bin/archive.sh

ENTRYPOINT ["/entrypoint.sh"]
