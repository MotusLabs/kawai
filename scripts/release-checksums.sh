#!/bin/sh
# Generate the SHA256SUMS file for a kawai release directory, or exit 1.
#
# The updater treats this file as its only trust anchor: it refuses an update
# whose tarball hash is not listed (see openspec/changes/add-update-checker).
# A release that would ship without a complete checksum file must therefore
# never be created — a missing tarball or an unreadable file fails the publish
# job instead of uploading a partial manifest.
#
# Usage: release-checksums.sh <release-dir> <base-name>...
# For every base name (the release passes `kawai` and, during the rename
# transition, the legacy `agentboard`), expects the four platform tarballs
# <base-name>-<platform>.tar.gz inside <release-dir>, and writes
# <release-dir>/SHA256SUMS naming each one: four entries per base name.

set -eu

if [ "$#" -lt 2 ]; then
	echo "usage: $0 <release-dir> <base-name>..." >&2
	exit 1
fi

release_dir=$1
shift
platforms="darwin-arm64 darwin-x64 linux-x64 linux-arm64"

checksums_file="$release_dir/SHA256SUMS"
: > "$checksums_file"

expected=0
for base in "$@"; do
	for platform in $platforms; do
		expected=$((expected + 1))
		tarball="$base-$platform.tar.gz"
		if [ ! -f "$release_dir/$tarball" ]; then
			echo "error: $tarball is missing from $release_dir; refusing to publish without a complete checksum file" >&2
			exit 1
		fi
		# Hash from inside the directory so entries name the bare tarball, the
		# way release assets (and a user verifying by hand) are named.
		if ! ( cd "$release_dir" && sha256sum "$tarball" ) >> "$checksums_file" 2>/dev/null; then
			echo "error: could not hash $tarball; refusing to publish without a complete checksum file" >&2
			exit 1
		fi
	done
done

entries=$(grep -c . "$checksums_file")
if [ "$entries" -ne "$expected" ]; then
	echo "error: expected $expected checksum entries, wrote $entries; refusing to publish" >&2
	exit 1
fi

echo "SHA256SUMS written with $entries entries"
