#!/usr/bin/env bash
# Fetches the WebRTC library and takes one class out of it: the one that opens the microphone.
# app/src/main/java/org/webrtc/audio/WebRtcAudioRecord.java is the same class, able to record what the phone is playing instead.
set -euo pipefail; cd "$(dirname "$0")"; V=144.7559.15; SUM="fc7c8d027eb33860ccbb7847988f7f942d44a92d1f575348bba6c0250cde4071"
T="$(mktemp -d)"; curl -fsSL -o "$T/w.aar" "https://repo1.maven.org/maven2/io/github/webrtc-sdk/android/$V/android-$V.aar"; sha256sum "$T/w.aar"
[ -z "$SUM" ] || echo "$SUM  $T/w.aar" | sha256sum -c -
(cd "$T" && unzip -q w.aar classes.jar && zip -qd classes.jar 'org/webrtc/audio/WebRtcAudioRecord*.class' && zip -q w.aar classes.jar)
mkdir -p app/libs; mv "$T/w.aar" app/libs/webrtc.aar; rm -rf "$T"
