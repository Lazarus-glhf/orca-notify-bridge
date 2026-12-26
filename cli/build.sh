#!/bin/sh
# 用法：sh cli/build.sh [已存在的输出目录]
# 插件目录不得包含 exe，因此只输出到仓库之外。未指定目录时新建临时目录。
set -eu
root=$(cd "$(dirname "$0")/.." && pwd -P)
if [ "$#" -gt 0 ]; then
  out=$(cd "$1" && pwd -P)
else
  out=$(mktemp -d)
  out=$(cd "$out" && pwd -P)
fi
case "$out/" in
  "$root"/*) echo "输出目录不能位于插件仓库内：$out" >&2; exit 1 ;;
esac
if [ -e "$out/orca-notify.exe" ]; then
  echo "文件已存在，未覆盖：$out/orca-notify.exe" >&2
  exit 1
fi
cd "$root/cli"
export GOOS=windows GOARCH=amd64 CGO_ENABLED=0
go build -trimpath -buildvcs=false -ldflags='-s -w' -o "$out/orca-notify.exe" .
echo "$out/orca-notify.exe"
