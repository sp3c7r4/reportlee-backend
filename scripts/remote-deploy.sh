#!/bin/bash
# ------------------------------------------------------------------
# Runs ON the instance, as root: through SSM on every deploy, and from boot.sh when the
# Auto Scaling group launches a new instance.
#
# Env in: S3_BUCKET, ARTIFACT_KEY, ENV_KEY, RUN_MIGRATIONS (1 on exactly one instance per
# deploy; boot.sh always passes 0, or every scale-out would race on the schema).
#
# Layout: /opt/reportlee/app is the live release (PM2 cwd). A new release is built in
# /opt/reportlee/next, then swapped in, so a failed download or npm ci never touches the
# running app. The previous release stays in /opt/reportlee/app.prev for a manual rollback.
# ------------------------------------------------------------------
set -euo pipefail

RUN_AS=ec2-user
ROOT=/opt/reportlee
APP="$ROOT/app"
NEXT="$ROOT/next"
PREV="$ROOT/app.prev"

mkdir -p "$ROOT"
rm -rf "$NEXT"; mkdir -p "$NEXT"

echo "==> Download ${ARTIFACT_KEY}"
aws s3 cp "s3://${S3_BUCKET}/${ARTIFACT_KEY}" /tmp/release.tar.gz --only-show-errors
tar -xzf /tmp/release.tar.gz -C "$NEXT"
# @info - --ignore-scripts: package.json "prepare" runs husky, a devDependency that is absent here, and fails the install. @node-rs/argon2 ships prebuilt binaries, so it needs no install script.
# @info - The app loads .env.production from its cwd (src/config/env.ts, dotenvx).
aws s3 cp "s3://${S3_BUCKET}/${ENV_KEY}" "$NEXT/.env.production" --only-show-errors
chmod 600 "$NEXT/.env.production"

echo "==> npm ci (production dependencies)"
(cd "$NEXT" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund)
chown -R "$RUN_AS:$RUN_AS" "$NEXT"

# @info - RDS signs its server certificate with an Amazon CA that Node does not ship. pg treats
# sslmode=require as verify-full, so without this bundle the app and the migration both fail
# with SELF_SIGNED_CERT_IN_CHAIN. ecosystem.config.cjs points PM2 at the same file.
RDS_CA="$ROOT/rds-global-bundle.pem"
[ -s "$RDS_CA" ] || curl -fsSL https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem -o "$RDS_CA"
export NODE_EXTRA_CA_CERTS="$RDS_CA"

if [ -f "$ROOT/STAGING" ]; then
  echo "==> Staging services (Postgres, Redis, Mailpit)"
  # @info - Staging only: the marker is created by the staging instance's user-data. The
  # compose passwords are cut out of the same env file the app reads, so they cannot drift.
  STG="$ROOT/staging"; mkdir -p "$STG"
  cp "$NEXT/docker-compose.staging.yml" "$STG/docker-compose.yml"
  cp "$NEXT/postgres.conf" "$NEXT/redis.conf" "$STG/"
  grep -E '^(POSTGRES|REDIS)_PASSWORD=' "$NEXT/.env.production" > "$STG/.env"
  chmod 600 "$STG/.env"
  (cd "$STG" && docker compose up -d --wait --remove-orphans)
fi

if [ "${RUN_MIGRATIONS:-0}" = "1" ]; then
  echo "==> Migrations (this instance only)"
  (cd "$NEXT" && runuser -u "$RUN_AS" -- env NODE_ENV=production node dist/migrate.js)
fi

echo "==> Swap release"
rm -rf "$PREV"
[ -d "$APP" ] && mv "$APP" "$PREV"
mv "$NEXT" "$APP"

pm2_as() { runuser -u "$RUN_AS" -- env HOME="/home/$RUN_AS" pm2 "$@"; }

echo "==> PM2 reload"
# @info - app-api runs in cluster mode, so reload swaps workers one at a time (no dropped
# requests); app-workers is a fork and is restarted after it finishes its running job.
pm2_as startOrReload "$APP/ecosystem.config.cjs" --update-env
pm2_as save

echo "==> Health check"
for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null http://127.0.0.1:5000/; then
    echo "Healthy."
    exit 0
  fi
  sleep 2
done

echo "Health check failed; restoring the previous release"
if [ -d "$PREV" ]; then
  rm -rf "$APP"; mv "$PREV" "$APP"
  pm2_as startOrReload "$APP/ecosystem.config.cjs" --update-env || true
fi
exit 1
