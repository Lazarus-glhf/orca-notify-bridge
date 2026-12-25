#!/bin/sh
set -eu
cd "$(dirname "$0")"
mkdir -p ../bin
export GOOS=windows GOARCH=amd64 CGO_ENABLED=0
go build -trimpath -buildvcs=false -ldflags='-s -w' -o ../bin/orca-notify.exe .
