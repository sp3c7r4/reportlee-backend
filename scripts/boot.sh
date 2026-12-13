#!/bin/bash
# ------------------------------------------------------------------
# Instance bootstrap hook. The Auto Scaling group's user-data downloads this file from
# s3://<bucket>/<prefix>/boot.sh and runs it at launch, so a scaled-out instance installs
# the newest release by itself. CI uploads it, and the LATEST pointer, on every deploy.
#
# Env in: S3_BUCKET, S3_PREFIX (default deploy/reportlee-backend; staging passes its own).
# It must NOT run migrations: those run once from the deploy (ssm-deploy.sh).
# ------------------------------------------------------------------
set -euo pipefail

S3_PREFIX="${S3_PREFIX:-deploy/reportlee-backend}"

if ! aws s3 cp "s3://${S3_BUCKET}/${S3_PREFIX}/LATEST" /tmp/LATEST --only-show-errors; then
  echo "WARN: no release published yet (${S3_PREFIX}/LATEST). The first deploy installs it."
  exit 0
fi

# @info - Parsed, never sourced: the pointer comes from S3, so it is data, not code.
ARTIFACT_KEY=$(sed -n 's/^ARTIFACT_KEY=//p' /tmp/LATEST | tr -d '\r')
ENV_KEY=$(sed -n 's/^ENV_KEY=//p' /tmp/LATEST | tr -d '\r')
[ -n "$ARTIFACT_KEY" ] && [ -n "$ENV_KEY" ] || { echo "LATEST is malformed"; exit 1; }

aws s3 cp "s3://${S3_BUCKET}/${ARTIFACT_KEY}" /tmp/boot-release.tar.gz --only-show-errors
mkdir -p /tmp/boot-release
tar -xzf /tmp/boot-release.tar.gz -C /tmp/boot-release scripts/remote-deploy.sh

S3_BUCKET="$S3_BUCKET" ARTIFACT_KEY="$ARTIFACT_KEY" ENV_KEY="$ENV_KEY" RUN_MIGRATIONS=0 \
  bash /tmp/boot-release/scripts/remote-deploy.sh
