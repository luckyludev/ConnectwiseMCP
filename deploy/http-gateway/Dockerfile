FROM python:3.15-slim@sha256:b70a7fb3e60ceaf202ec9643be7d05cfddd334840ec58c54cda64242d743e41d

WORKDIR /app

RUN apt-get update \
  && apt-get install --only-upgrade -y --no-install-recommends \
    libc-bin \
    libc6 \
    libpcre2-8-0 \
    libssl3t64 \
    libzstd1 \
    login \
    openssl \
    openssl-provider-legacy \
    passwd \
  && for package in libssl3t64 openssl openssl-provider-legacy; do \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$package")" ge '3.5.7-1~deb13u3' || exit 1; \
  done \
  && for package in libc-bin libc6; do \
    dpkg --compare-versions "$(dpkg-query -W -f='${Version}' "$package")" ge '2.41-12+deb13u6' || exit 1; \
  done \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' login)" ge '1:4.16.0-2+really2.41.5-0+deb13u1' \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' passwd)" ge '1:4.17.5-0+deb13u1' \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libpcre2-8-0)" ge '10.46-1~deb13u3' \
  && dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge '1.5.7+dfsg-1+deb13u1' \
  && rm -rf /var/lib/apt/lists/*

COPY http-gateway/requirements.lock /app/requirements.lock
RUN pip install --no-cache-dir --require-hashes --only-binary=:all: -r /app/requirements.lock \
  && groupadd --gid 10001 app \
  && useradd --uid 10001 --gid app --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin app

# Copy only the MCP modules and database required by the rollback gateway. Keep
# the read-only API catalog under the unprivileged app user without broad COPYs
# that could embed local credentials, logs, backups, or other workspace files.
COPY --chown=app:app \
  cwm-mcp/api_gateway/__init__.py \
  cwm-mcp/api_gateway/api_db_utils.py \
  cwm-mcp/api_gateway/connectwise_api.db \
  cwm-mcp/api_gateway/fast_memory_db.py \
  cwm-mcp/api_gateway/server.py \
  /app/mcp-server/api_gateway/
COPY --chown=app:app http-gateway/app/main.py /app/gateway/main.py

# Default env for module discovery
ENV PYTHONPATH="/app/mcp-server"

EXPOSE 8000

USER 10001:10001

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://localhost:8000/health', timeout=5).read()"]

CMD ["python", "-m", "uvicorn", "gateway.main:app", "--host", "0.0.0.0", "--port", "8000"]
