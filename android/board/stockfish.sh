#!/usr/bin/env bash
# Builds Stockfish for Android, so that the board view can use every core of the phone; in the page
# itself it only gets one. The source comes from Ubuntu's archive, unchanged, with the network it plays with.
#   board/build/stockfish/jni/             the engine for each kind of processor, twice for 64-bit ARM: newer ones
#                                          have dot product instructions, which make it faster
#   board/build/stockfish/assets/engine/   its network, shared by all
# Run once before a Gradle build. Without it the apps still build and use the Stockfish inside the page.
set -euo pipefail
cd "$(dirname "$0")"

VERSION=16
SHA256=a928bcf1ba7894a14ff15f78f2b4081396c5ed3cf5f2aab29b0827423fd883e8
NET=nn-5af11540bbfe.nnue
OUT=$PWD/build/stockfish

NDK=${ANDROID_NDK_HOME:-$(ls -d "${ANDROID_HOME:?set ANDROID_HOME to the Android SDK}"/ndk/* | sort -V | tail -1)}
BIN=$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT

curl -fsSL --retry 5 --retry-all-errors -o "$tmp/src.tar.gz" "http://archive.ubuntu.com/ubuntu/pool/universe/s/stockfish/stockfish_$VERSION.orig.tar.gz"
echo "$SHA256  $tmp/src.tar.gz" | sha256sum -c -
mkdir "$tmp/src" && tar xzf "$tmp/src.tar.gz" -C "$tmp/src" --strip-components=1

rm -rf "$OUT"; mkdir -p "$OUT/assets/engine"
build() { # ABI, file, compiler, flags: what Stockfish's own Makefile passes for the matching ARCH with COMP=ndk
  local abi=$1 name=$2 cxx=$3; shift 3
  mkdir -p "$OUT/jni/$abi"
  (cd "$tmp/src/src" && "$BIN/$cxx-linux-android${EABI:-}26-clang++" -std=c++17 -O3 -flto -DNDEBUG -fno-exceptions -fPIE -pie \
    -DUSE_POPCNT -DNNUE_EMBEDDING_OFF "$@" ./*.cpp syzygy/*.cpp nnue/*.cpp nnue/features/*.cpp \
    -static-libstdc++ -Wl,-z,max-page-size=16384 -s -o "$OUT/jni/$abi/$name")
}
# Android only unpacks files named lib*.so, and only runs programs it has unpacked itself. An app with a program for one
# kind of processor can't be installed on any other, so there is one for each kind that phones have.
build arm64-v8a libstockfish.so aarch64 -DIS_64BIT -DUSE_NEON=8
build arm64-v8a libstockfish_dotprod.so aarch64 -DIS_64BIT -DUSE_NEON=8 -march=armv8.2-a+dotprod -DUSE_NEON_DOTPROD
EABI=eabi build armeabi-v7a libstockfish.so armv7a -mthumb -march=armv7-a -mfloat-abi=softfp -mfpu=neon -DUSE_NEON=7
build x86_64 libstockfish.so x86_64 -DIS_64BIT -msse -msse3 -mpopcnt -msse4.1 -mssse3 -msse2 -DUSE_SSE41 -DUSE_SSSE3 -DUSE_SSE2
cp "$tmp/src/src/$NET" "$OUT/assets/engine/"
find "$OUT" -type f -exec ls -l {} +
