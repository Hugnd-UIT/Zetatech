#!/bin/sh
# Zetatech start script
#
# Usage:
#   ./start.sh                              run in the foreground (Ctrl-C to stop)
#   nohup ./start.sh >zetatech.log 2>&1 &   run persistently in the background
#   ./start.sh -addr :9000 

set -u

cd "$(dirname "$0")" || exit 1

BIN=./zetatech
[ -x "$BIN" ] || { echo "[zetatech] executable $BIN not found" >&2; exit 1; }

MAX_DELAY=60

child=0
stopping=0

forward() {
	stopping=1
	if [ "$child" -ne 0 ]; then
		kill -TERM "$child" 2>/dev/null || true
	fi
}
trap forward INT TERM

delay=1
while :; do
	"$BIN" "$@" &
	child=$!

	wait "$child"
	code=$?
	if [ "$code" -gt 128 ]; then
		wait "$child"
		code=$?
	fi
	child=0

	if [ "$stopping" -eq 1 ]; then
		echo "[zetatech] stopped"
		exit 0
	fi

	case "$code" in
		0)
			echo "[zetatech] exited normally"
			exit 0
			;;
		*)
			echo "[zetatech] abnormal exit code=$code, restarting in ${delay}s" >&2
			sleep "$delay"
			delay=$((delay * 2))
			[ "$delay" -gt "$MAX_DELAY" ] && delay=$MAX_DELAY
			;;
	esac
done