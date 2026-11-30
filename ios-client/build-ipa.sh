#!/bin/bash
# Construit et signe le .ipa de DroidWeb Client (iOS).
# Prérequis : Xcode installé, licence acceptée (sudo xcodebuild -license accept),
# certificat « Apple Development » dans le trousseau (compte Apple gratuit OK).
set -euo pipefail
cd "$(dirname "$0")"
TEAM="HJ57NW98BP"

echo "== Archive (signature development, équipe $TEAM) =="
xcodebuild -project DroidWebClient.xcodeproj -scheme DroidWebClient \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath build/DroidWebClient.xcarchive \
  archive -allowProvisioningUpdates \
  DEVELOPMENT_TEAM="$TEAM" \
  CODE_SIGN_IDENTITY="Apple Development" \
  CODE_SIGN_STYLE=Automatic

echo "== Export .ipa =="
cat > build/exportOptions.plist <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>development</string>
  <key>teamID</key><string>$TEAM</string>
  <key>signingStyle</key><string>automatic</string>
  <key>stripSwiftSymbols</key><true/>
  <key>destination</key><string>export</string>
</dict></plist>
EOF
xcodebuild -exportArchive -archivePath build/DroidWebClient.xcarchive \
  -exportPath build -exportOptionsPlist build/exportOptions.plist

cp build/DroidWebClient.ipa ../DroidWeb-Client.ipa
echo "✅ IPA prêt : $(pwd)/../DroidWeb-Client.ipa ($(du -h ../DroidWeb-Client.ipa | cut -f1))"
echo "Installation : Xcode → Window → Devices and Simulators → '+' sur l'iPhone, ou double-clic dans le Finder (macOS 15+)."
echo "Note : signature 'development' gratuite = valide 7 jours, 3 appareils max. Pour l'App Store/TestFlight : compte Apple Developer payant (99 $/an)."
