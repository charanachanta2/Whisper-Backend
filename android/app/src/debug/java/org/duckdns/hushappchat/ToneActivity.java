package org.duckdns.hushappchat;

import android.app.Activity;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;
import android.os.Bundle;
import android.view.View;

/** Stands in for a music app in the emulator test: a green screen and a tone in the left ear only. */
public class ToneActivity extends Activity {
  private static AudioTrack playing; // kept, or Android would clean it up and go silent

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b); View v = new View(this); v.setBackgroundColor(0xFF00C853); setContentView(v);
    if (playing != null) return; int rate = 48000; short[] s = new short[rate * 2]; for (int i = 0; i < rate; i++) s[i * 2] = (short) (Math.sin(2 * Math.PI * 440 * i / rate) * 20000);
    AudioTrack t = new AudioTrack.Builder().setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()).setAudioFormat(new AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build()).setTransferMode(AudioTrack.MODE_STATIC).setBufferSizeInBytes(s.length * 2).build();
    t.write(s, 0, s.length); t.setLoopPoints(0, rate, -1); t.play(); playing = t;
  }
}
