#!/bin/sh
set -eu

mode=$1
shift
mkdir -p "$(dirname "$SOAK_NATIVE_PATH")"
mkdir "$SOAK_NATIVE_PATH"
case "$mode" in
  perf)
    perf record --clockid mono --call-graph fp --user-callchains -m 4096 \
      -e page-faults -c 1 \
      -e syscalls:sys_enter_mmap -e syscalls:sys_exit_mmap \
      -e syscalls:sys_enter_munmap -e syscalls:sys_exit_munmap \
      -e syscalls:sys_enter_madvise -e syscalls:sys_exit_madvise \
      -e syscalls:sys_enter_mprotect -e syscalls:sys_exit_mprotect \
      -o "$SOAK_NATIVE_PATH/perf.data" -- \
      "$@" > "$SOAK_NATIVE_PATH/result.json"
    ;;
  heaptrack)
    heaptrack -o "$SOAK_NATIVE_PATH/heaptrack" "$@" > "$SOAK_NATIVE_PATH/stdout.log"
    grep '^{' "$SOAK_NATIVE_PATH/stdout.log" > "$SOAK_NATIVE_PATH/result.json"
    ;;
  *) exit 2 ;;
esac
if [ -f "$SOAK_NATIVE_PATH/pid" ]; then
  read -r worker_pid < "$SOAK_NATIVE_PATH/pid"
  if [ -f "/tmp/perf-$worker_pid.map" ]; then
    cp "/tmp/perf-$worker_pid.map" "$SOAK_NATIVE_PATH/perf-$worker_pid.map"
  fi
fi
cat "$SOAK_NATIVE_PATH/result.json"
