#!/usr/bin/env bash
# Build the small FFmpeg subset used by the Linux gateway. No downloads, no
# system-wide install. The existing Sunshine SDK deliberately omits decoders.
set -euo pipefail
[[ $(uname -sm) == "Linux x86_64" ]] || { echo "Requires Linux x86_64" >&2; exit 1; }
[[ $# == 1 && $1 = /* && ! -e $1 && $1 != *[[:space:]]* ]] || {
  echo 'Usage: prepare-adaptive.sh /absolute/new/sdk-directory' >&2
  exit 2
}
dest=$1
source_root=$(cd "$(dirname "$0")/../../sunshine/third-party/build-deps/third-party" && pwd)
ffmpeg=$source_root/FFmpeg/FFmpeg
headers=$source_root/nv_codec_headers_13
build=$(mktemp -d "${TMPDIR:-/tmp}/stream-kit-codec.XXXXXXXX")
trap 'rm -r -- "$build"' EXIT
cd "$build"
sed "s#@@PREFIX@@#$headers#" "$headers/ffnvcodec.pc.in" > ffnvcodec.pc
export PKG_CONFIG_PATH="$build"
asm=()
if ! command -v nasm >/dev/null; then
  echo "NASM unavailable, building without x86 assembly scaling optimizations" >&2
  asm+=(--disable-x86asm)
fi
bash "$ffmpeg/configure" --prefix="$dest" --disable-all --disable-autodetect \
  --enable-static --enable-pic --disable-debug --disable-doc "${asm[@]}" \
  --enable-avcodec --enable-avutil --enable-swscale --enable-pthreads \
  --enable-ffnvcodec --enable-cuda --enable-nvdec --enable-nvenc \
  --enable-decoder=h264 --enable-hwaccel=h264_nvdec --enable-encoder=h264_nvenc
for component in H264_DECODER H264_NVDEC_HWACCEL H264_NVENC_ENCODER; do
  grep -qx "#define CONFIG_${component} 1" config_components.h
done
make -j"${STREAM_KIT_CODEC_JOBS:-2}" install
cp "$ffmpeg/COPYING.LGPLv2.1" "$dest/"
cp "$headers/README" "$dest/NV-CODEC-HEADERS"
