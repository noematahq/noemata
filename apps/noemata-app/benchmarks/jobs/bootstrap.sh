#!/bin/bash
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
mkdir -p /home/bench
cd /home/bench
# Batch retries may reuse a VM. Never combine measurements from different attempts.
export BENCH_ATTEMPT="$(date -u +%Y%m%dT%H%M%S)-$(cat /proc/sys/kernel/random/uuid)"
export BENCH_OUTPUT="$BENCH_DESTINATION/attempts/$BENCH_ATTEMPT"
exec > >(tee bootstrap.log) 2>&1
trap 'code=$?; gcloud storage cp bootstrap.log "$BENCH_OUTPUT/bootstrap.log" || true; exit "$code"' EXIT
apt-get update -qq
apt-get install -y -qq curl xz-utils git python3 build-essential ca-certificates
command -v gcloud
rm -rf input
mkdir input
gcloud storage cp "$BENCH_INPUT" input.tgz
printf '%s  input.tgz\n' "$BENCH_INPUT_SHA256" | sha256sum -c -
tar -xzf input.tgz -C input
mkdir -p /opt/bench-node
curl -fsSL "https://nodejs.org/dist/v$BENCH_NODE_VERSION/node-v$BENCH_NODE_VERSION-linux-x64.tar.xz" -o node.tar.xz
curl -fsSL "https://nodejs.org/dist/v$BENCH_NODE_VERSION/SHASUMS256.txt" -o node-shasums.txt
expected=$(awk -v file="node-v$BENCH_NODE_VERSION-linux-x64.tar.xz" '$2 == file {print $1}' node-shasums.txt)
printf '%s  node.tar.xz\n' "$expected" | sha256sum -c -
tar -xJf node.tar.xz -C /opt/bench-node --strip-components=1
export PATH="/opt/bench-node/bin:$PATH"
npm install -g "pnpm@$BENCH_PNPM_VERSION"
node input/runner/execute.mjs
