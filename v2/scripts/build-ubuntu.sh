#!/usr/bin/env bash
set -euo pipefail
umask 022

# Resolve inputs relative to the repository, independent of the caller's directory.
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$root"

# The first package targets the Ubuntu amd64 desktop.
[[ "$(dpkg --print-architecture)" == amd64 ]] || { echo 'Build on Linux amd64.' >&2; exit 1; }
node -e 'const [major,minor]=process.versions.node.split(".").map(Number);if(process.platform!=="linux"||process.arch!=="x64"||major<22||(major===22&&minor<12))process.exit(1)' ||
	{ echo 'Use an amd64 Linux Node.js 22.12+ installation.' >&2; exit 1; }

# Bundle the official runtime and its license together.
node_path="$(node -p 'process.execPath')"
node_license="$(dirname -- "$node_path")/../LICENSE"
[[ -f "$node_license" ]] || { echo 'Use an official Node.js distribution with its LICENSE file.' >&2; exit 1; }

# Compile the Vue pages before including their static bundle in the package.
npm run build

# An optional Debian version lets the installation test build an older candidate.
version="${1:-$(node -p 'require("./package.json").version')}"
dpkg --validate-version "$version"
output="$root/release/ubuntu"
mkdir -p -- "$output"
stage="$(mktemp -d "$output/.build.XXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
package="$stage/package"

# Copy only runtime code, public source data and frontend assets.
install -d "$package/DEBIAN" "$package/usr/lib/jobdesk"
cp -R -- bin core mcp sources store web server.mjs package.json "$package/usr/lib/jobdesk/"
cp -R -- build/frontend "$package/usr/lib/jobdesk/web-vue"
rm -rf -- "$package/usr/lib/jobdesk/sources/fixtures"
# Normalize modes inherited from shared folders before installing executables.
find "$package/usr/lib/jobdesk" -type d -exec chmod 0755 {} +
find "$package/usr/lib/jobdesk" -type f -exec chmod 0644 {} +
install -m 0755 "$node_path" "$package/usr/lib/jobdesk/node"
install -Dm 0755 scripts/ubuntu/jobdesk "$package/usr/bin/jobdesk"
install -Dm 0644 scripts/ubuntu/jobdesk.desktop "$package/usr/share/applications/jobdesk.desktop"
install -Dm 0644 web/icon.svg "$package/usr/share/icons/hicolor/scalable/apps/jobdesk.svg"
install -Dm 0644 ../LICENSE "$package/usr/share/doc/jobdesk/copyright"
install -Dm 0644 "$node_license" "$package/usr/share/doc/jobdesk/nodejs-license"

# Declare the launcher and bundled runtime's system dependencies.
cat > "$package/DEBIAN/control" <<EOF
Package: jobdesk
Version: $version
Section: utils
Priority: optional
Architecture: amd64
Maintainer: Job Desk contributors <Rrrayy@users.noreply.github.com>
Depends: libc6, libstdc++6, libgcc-s1, xdg-utils
Recommends: fonts-noto-cjk
Homepage: https://github.com/Rrrayy/job-desk
Description: Local workspace for job applications
 Find roles, prepare resumes, and track applications in a local web interface.
EOF

# Build beside the final file so a failed build leaves the last package usable.
filename="jobdesk_${version}_amd64.deb"
dpkg-deb --root-owner-group --build "$package" "$stage/$filename"
mv -f -- "$stage/$filename" "$output/$filename"
echo "$output/$filename"
