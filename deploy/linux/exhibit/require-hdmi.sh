#!/bin/sh
set -eu

if [ "$#" -ne 1 ] || ! output=$(/usr/bin/cat -- "$1") || [ -z "$output" ]; then
    echo 'Stream Kit HDMI output is not configured.' >&2
    exit 1
fi

if ! outputs=$(/usr/bin/timeout 4 /usr/bin/xrandr --current); then
    echo 'Stream Kit cannot query the graphical session.' >&2
    exit 1
fi

if ! printf '%s\n' "$outputs" | /usr/bin/awk -v output="$output" '
    $1 == output && $2 == "connected" && $3 == "primary" &&
        $4 ~ /^1920x1080[+-][0-9]+[+-][0-9]+$/ { valid = 1 }
    END { exit !valid }
'; then
    echo 'Stream Kit requires its configured HDMI output to be active at 1920x1080.' >&2
    exit 1
fi
