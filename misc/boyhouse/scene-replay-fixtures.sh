#!/usr/bin/env bash
# Run after the native server build. Example:
# bash misc/boyhouse/scene-replay-fixtures.sh /game-data > build/scene-replay-fixtures.json
set -euo pipefail
src=$(cd "$(dirname "$0")/../.." && pwd)
data=${1:?Expected the directory containing the five masters}
deps="$src/build/vcpkg_installed/x64-linux"
bin=$(mktemp)
trap 'rm -f "$bin"' EXIT
"${CXX:-g++}" -std=c++20 -I"$src/libespm/include" -I"$src/viet/include" -I"$deps/include" \
  "$src/misc/boyhouse/scene-replay-fixtures.cpp" "$src/build/libespm/libespm.a" \
  "$src/build/viet/libviet.a" -L"$deps/lib" -lsodium -lfmt -lz -lpthread -o "$bin"
"$bin" "$data" "${@:2}"
