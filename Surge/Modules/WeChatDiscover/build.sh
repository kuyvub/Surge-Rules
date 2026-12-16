#!/bin/bash
set -eu
cd "$(dirname "$0")"
dest="build/微信发现页助手.app"
mkdir -p "$dest/Contents/MacOS" "$dest/Contents/Resources"
swiftc -swift-version 5 -module-cache-path "$PWD/build/swift-cache" -target arm64-apple-macos14.2 -O Discover.swift main.swift -o "$dest/Contents/MacOS/Discover"
plutil -lint Info.plist
cp Info.plist "$dest/Contents/"
cp 使用说明.txt "$dest/Contents/Resources/"
codesign --force --sign - "$dest"
codesign --verify --strict "$dest"
