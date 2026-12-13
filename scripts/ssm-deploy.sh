#!/bin/bash
# ------------------------------------------------------------------
# CI side of the deploy (run by .github/workflows/deploy.yml).
# Finds every running instance tagged Name=$INSTANCE_TAG and installs the uploaded release
# on each, ONE AT A TIME so the fleet never goes down together. The first instance also runs
# the database migrations (RUN_MIGRATIONS=1); the others skip them.
#
# Env in: S3_BUCKET, ARTIFACT_KEY, ENV_KEY, INSTANCE_TAG. AWS credentials come from the job.
# ------------------------------------------------------------------
set -euo pipefail

IDS=$(aws ec2 describe-instances \
  --filters "Name=tag:Name,Values=${INSTANCE_TAG}" "Name=instance-state-name,Values=running" \
  --query "Reservations[].Instances[].InstanceId" --output text)
[ -n "$IDS" ] || { echo "no running instance tagged ${INSTANCE_TAG}"; exit 1; }
echo "Instances: $IDS"

deploy_one() {
  local id="$1" migrate="$2" cmd params cmd_id status
  cmd="cd /tmp && aws s3 cp s3://${S3_BUCKET}/${ARTIFACT_KEY} /tmp/release.tar.gz --only-show-errors && tar -xzf /tmp/release.tar.gz scripts/remote-deploy.sh && S3_BUCKET=${S3_BUCKET} ARTIFACT_KEY=${ARTIFACT_KEY} ENV_KEY=${ENV_KEY} RUN_MIGRATIONS=${migrate} bash scripts/remote-deploy.sh > /tmp/reportlee-deploy.log 2>&1; EXIT=\$?; echo EXIT=\$EXIT; tail -60 /tmp/reportlee-deploy.log; exit \$EXIT"
  params=$(jq -nc --arg c "$cmd" '{commands: [$c]}')
  cmd_id=$(aws ssm send-command --instance-ids "$id" --document-name "AWS-RunShellScript" \
    --timeout-seconds 900 --parameters "$params" --query "Command.CommandId" --output text)
  echo "[$id] SSM command $cmd_id (migrations=${migrate})"

  for _ in $(seq 1 90); do
    status=$(aws ssm get-command-invocation --command-id "$cmd_id" --instance-id "$id" \
      --query "Status" --output text 2>/dev/null || echo "Pending")
    case "$status" in
      Success)
        echo "[$id] Deploy OK"; return 0 ;;
      Failed|TimedOut|Cancelled)
        # @info - Both streams, tailed: the install script writes progress to stdout and only
        # some failures reach stderr, so showing one stream hides the cause.
        echo "[$id] ${status}"
        echo "--- stdout (tail) ---"
        aws ssm get-command-invocation --command-id "$cmd_id" --instance-id "$id" \
          --query "StandardOutputContent" --output text | tr '\r' '\n' | tail -40
        echo "--- stderr (tail) ---"
        aws ssm get-command-invocation --command-id "$cmd_id" --instance-id "$id" \
          --query "StandardErrorContent" --output text | tail -40
        return 1 ;;
    esac
    sleep 10
  done
  echo "[$id] Deploy timed out"; return 1
}

first=1
for id in $IDS; do
  deploy_one "$id" "$first"
  first=0
done
echo "All instances deployed."
