#!/bin/bash
# native reference renders (docker, 32 bit x86 linux): the same c, built with gcc. output in test/native/out.
# run `bash build.sh` first (it fetches vendor/miniBAE).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$(dirname "$here")")"
mkdir -p "$here/out"
docker build -q --platform linux/386 -t webbae-native "$here" > /dev/null
docker run --rm --platform linux/386 \
  -v "$root/vendor/miniBAE:/vendor:ro" -v "$root/engine:/engine:ro" -v "$root/test/midi:/midi:ro" \
  -v "$root/assets/minibae-nokia-3510.hsb:/bank.hsb:ro" -v "$here/inside.sh:/inside.sh:ro" -v "$here/out:/out" \
  webbae-native bash /inside.sh
