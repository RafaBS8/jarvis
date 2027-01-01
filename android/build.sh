#!/bin/sh
# Builds android/jarvis.apk without Android Studio or Gradle.
#
#   apt-get install aapt apksigner zipalign dalvik-exchange   (Debian/Ubuntu)
#   ANDROID_JAR   any android.jar of API 34 or later
#   KEYSTORE      the signing key. Android only updates an installed app when
#                 the new one is signed with the same key, so keep it safe and
#                 never commit it. Made with:
#                 keytool -genkeypair -keystore jarvis.keystore -alias jarvis \
#                   -keyalg RSA -keysize 2048 -validity 20000 -dname CN=Jarvis
#   KEYSTORE_PASS its password
set -eu
cd "$(dirname "$0")"
: "${ANDROID_JAR:?}" "${KEYSTORE:?}" "${KEYSTORE_PASS:?}"
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
mkdir "$out/gen" "$out/classes"

aapt2 compile --dir res -o "$out/res.zip"
aapt2 link -I "$ANDROID_JAR" --manifest AndroidManifest.xml --java "$out/gen" \
  -o "$out/raw.apk" "$out/res.zip"
javac -nowarn --release 8 -classpath "$ANDROID_JAR" -d "$out/classes" \
  $(find src "$out/gen" -name '*.java')
dalvik-exchange --dex --min-sdk-version=26 --output="$out/classes.dex" "$out/classes"
(cd "$out" && zip -q -j raw.apk classes.dex)
zipalign -f -p 4 "$out/raw.apk" "$out/aligned.apk"
export KEYSTORE_PASS
apksigner sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASS --out jarvis.apk "$out/aligned.apk"
rm -f jarvis.apk.idsig
apksigner verify --min-sdk-version 26 jarvis.apk
ls -l jarvis.apk
