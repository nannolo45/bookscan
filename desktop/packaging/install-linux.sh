#!/bin/sh
# Installs Bookscan for the current user (no root needed) and adds it to the app menu.
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
DEST="$HOME/.local/opt/bookscan"
rm -rf "$DEST" && mkdir -p "$DEST" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/256x256/apps"
cp -r "$HERE/Bookscan/." "$DEST/"
cp "$HERE/bookscan.png" "$HOME/.local/share/icons/hicolor/256x256/apps/bookscan.png"
cat > "$HOME/.local/share/applications/bookscan.desktop" <<DESK
[Desktop Entry]
Type=Application
Name=Bookscan
Comment=Digitize books from photos
Exec=$DEST/Bookscan
Icon=bookscan
Categories=Office;Graphics;Scanning;
Terminal=false
DESK
echo "Bookscan installed. Find it in your app menu (Activities > Bookscan)."
