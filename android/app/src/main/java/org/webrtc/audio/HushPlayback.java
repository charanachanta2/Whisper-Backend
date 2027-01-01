package org.webrtc.audio;

import android.media.AudioPlaybackCaptureConfiguration;

/** Set while the phone's own sound is shared: WebRtcAudioRecord then records that instead of the microphone. */
public final class HushPlayback {
  public static volatile AudioPlaybackCaptureConfiguration capture;
  private HushPlayback() {}
}
