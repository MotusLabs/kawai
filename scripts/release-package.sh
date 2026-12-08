#!/bin/sh
# Package the release assets from the build job's artifacts, or exit 1.
#
# Usage: release-package.sh <artifacts-dir> <release-dir>
# Expects <artifacts-dir>/kawai-<platform>/ holding bin/kawai and dist/client
# for the four platforms (one compile each, uploaded by the build job). For
# every platform it writes into <release-dir>:
#   kawai-<platform>             the raw binary
#   kawai-<platform>.tar.gz      bin/kawai + dist/client
#   agentboard-<platform>.tar.gz bin/agentboard + dist/client, for updaters
#                                that still fetch the legacy name during the
#                                rename transition
# The legacy tarball is derived from the same artifact by copying bin/kawai to
# bin/agentboard, so both tarballs carry byte-identical builds and nothing is
# compiled twice. The follow-up change that ends the transition drops it.

set -eu

if [ "$#" -ne 2 ]; then
	echo "usage: $0 <artifacts-dir> <release-dir>" >&2
	exit 1
fi

artifacts_dir=$1
release_dir=$2
platforms="darwin-arm64 darwin-x64 linux-x64 linux-arm64"
legacy_root=$(mktemp -d)
trap 'rm -rf "$legacy_root"' EXIT

mkdir -p "$release_dir"
for platform in $platforms; do
	artifact="$artifacts_dir/kawai-$platform"
	if [ ! -f "$artifact/bin/kawai" ] || [ ! -d "$artifact/dist/client" ]; then
		echo "error: $artifact must hold bin/kawai and dist/client; refusing to package" >&2
		exit 1
	fi
	cp "$artifact/bin/kawai" "$release_dir/kawai-$platform"
	tar -czf "$release_dir/kawai-$platform.tar.gz" -C "$artifact" bin/kawai dist/client

	legacy="$legacy_root/$platform"
	mkdir -p "$legacy/bin" "$legacy/dist"
	cp -p "$artifact/bin/kawai" "$legacy/bin/agentboard"
	cp -Rp "$artifact/dist/client" "$legacy/dist/client"
	tar -czf "$release_dir/agentboard-$platform.tar.gz" -C "$legacy" bin/agentboard dist/client
done

echo "packaged kawai-* and agentboard-* tarballs for: $platforms"
