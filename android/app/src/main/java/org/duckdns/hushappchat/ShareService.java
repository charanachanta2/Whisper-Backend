package org.duckdns.hushappchat;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.AudioAttributes;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;
import android.view.Display;
import android.view.Surface;
import android.widget.Toast;
import io.socket.client.Ack;
import io.socket.client.IO;
import io.socket.client.Socket;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;
import org.webrtc.AudioSource;
import org.webrtc.AudioTrack;
import org.webrtc.DataChannel;
import org.webrtc.DefaultVideoDecoderFactory;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.MediaStreamTrack;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RtpParameters;
import org.webrtc.RtpReceiver;
import org.webrtc.RtpSender;
import org.webrtc.RtpTransceiver;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;
import org.webrtc.audio.HushPlayback;
import org.webrtc.audio.JavaAudioDeviceModule;


/**
 * Sends this phone's screen, and the sound other apps play, to the people in one Hush room.
 * It has its own connection to Hush, so it carries on while the Hush page sleeps and another app is open.
 * Everything here runs on the main thread, so nothing needs locking.
 */
public class ShareService extends Service {
  private static final String TAG = "HushShare", CHANNEL = "share", STOP = "stop";
  private static final int NOTE = 7, MAX_PEOPLE = 8, LONG_EDGE = 1280, FPS = 30;
  private static final int LINE = 8_000_000; // what a phone's connection can usually send in total
  private final Handler main = new Handler(Looper.getMainLooper());
  private final Map<String, Peer> peers = new HashMap<>();
  private List<PeerConnection.IceServer> ice = new ArrayList<>();
  private Socket socket;
  private EglBase egl;
  private PeerConnectionFactory factory;
  private JavaAudioDeviceModule recorder;
  private MediaProjection projection;
  private VirtualDisplay mirror;
  private Surface canvas;
  private volatile long drawn;
  private SurfaceTextureHelper frames;
  private VideoSource videoSource;
  private VideoTrack videoTrack;
  private AudioSource audioSource;
  private AudioTrack audioTrack;
  private boolean running, ending, video, everStarted;
  private int width, height;

  static boolean canHear(Context c) { return Build.VERSION.SDK_INT >= 29 && c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED; }

  @Override public IBinder onBind(Intent i) { return null; }

  @Override public int onStartCommand(Intent i, int flags, int id) {
    if (i == null || STOP.equals(i.getAction())) { end(null); return START_NOT_STICKY; }
    Intent data = Build.VERSION.SDK_INT >= 33 ? i.getParcelableExtra("data", Intent.class) : i.getParcelableExtra("data");
    String ticket = i.getStringExtra("ticket");
    if (data == null || ticket == null) { end(null); return START_NOT_STICKY; }
    if (running) release(); // started again: the new answer replaces the old one
    video = i.getBooleanExtra("video", true);
    try {
      note("Connecting to the room");
      running = true; ending = false; everStarted = false;
      capture(data); connect(ticket);
    } catch (Exception e) { Log.e(TAG, "start", e); end("This phone couldn't start sharing."); }
    return START_NOT_STICKY;
  }

  // ---- The notification that is there as long as anything is shared
  private void note(String text) {
    NotificationManager m = getSystemService(NotificationManager.class);
    m.createNotificationChannel(new NotificationChannel(CHANNEL, "Sharing your screen", NotificationManager.IMPORTANCE_LOW));
    PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, ShareService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
    Intent home = getPackageManager().getLaunchIntentForPackage(getPackageName());
    Notification.Builder b = new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_note).setContentTitle(video ? "Sharing your screen" : "Sharing your music").setContentText(text).setOngoing(true).setShowWhen(false)
        .addAction(new Notification.Action.Builder(null, "Stop sharing", stop).build());
    if (home != null) b.setContentIntent(PendingIntent.getActivity(this, 2, home, PendingIntent.FLAG_IMMUTABLE));
    if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
    if (Build.VERSION.SDK_INT >= 29) startForeground(NOTE, b.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION); else startForeground(NOTE, b.build());
  }

  // ---- Picture and sound
  private final MediaProjection.Callback revoked = new MediaProjection.Callback() {
    @Override public void onStop() { main.post(() -> { if (running) end("Sharing stopped."); }); }
  };
  private final DisplayManager.DisplayListener turned = new DisplayManager.DisplayListener() {
    @Override public void onDisplayAdded(int id) {}
    @Override public void onDisplayRemoved(int id) {}
    @Override public void onDisplayChanged(int id) { if (id == Display.DEFAULT_DISPLAY) follow(); }
  };
  // A screen where nothing moves gives no new pictures, and someone who just joined would see nothing. So it's drawn again now and then.
  private long seen;
  private final Runnable refresh = new Runnable() {
    @Override public void run() {
      if (mirror == null) return; follow(); long n = drawn; if (n == seen && !peers.isEmpty()) try { mirror.setSurface(null); mirror.setSurface(canvas); } catch (Exception e) { Log.w(TAG, "refresh", e); }
      if (BuildConfig.DEBUG) Log.i(TAG, "drawn " + n + " at " + width + "x" + height); seen = n; main.postDelayed(this, 1500);
    }
  };
  private void follow() { if (mirror == null) return; int w = width, h = height; measure(); if (w != width || h != height) { turn(); tune(); } }
  @Override public void onConfigurationChanged(Configuration c) { super.onConfigurationChanged(c); follow(); }
  private void turn() {
    frames.setTextureSize(width, height);
    if (mirror != null && Build.VERSION.SDK_INT >= 31) { mirror.resize(width, height, 320); return; } // newer phones allow only one recording for each answer
    if (mirror != null) mirror.release();
    mirror = projection.createVirtualDisplay("Hush", width, height, 320, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, canvas, null, null);
  }
  private void measure() {
    // The panel's own size and which way it is turned. (The usual size in pixels is one step behind for a service.)
    Display d = getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY); int a = d.getMode().getPhysicalWidth(), b = d.getMode().getPhysicalHeight(); boolean side = d.getRotation() == Surface.ROTATION_90 || d.getRotation() == Surface.ROTATION_270; int w = side ? b : a, h = side ? a : b;
    double k = Math.min(1, LONG_EDGE / (double) Math.max(w, h)); width = Math.max(16, (int) Math.round(w * k / 16) * 16); height = Math.max(16, (int) Math.round(h * k / 16) * 16);
  }
  private void capture(Intent data) throws Exception {
    PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(getApplicationContext()).createInitializationOptions());
    egl = EglBase.create(); boolean sound = canHear(this);
    recorder = JavaAudioDeviceModule.builder(getApplicationContext()).setUseStereoInput(true).setInputSampleRate(48000).setUseHardwareAcousticEchoCanceler(false).setUseHardwareNoiseSuppressor(false).createAudioDeviceModule();
    factory = PeerConnectionFactory.builder().setAudioDeviceModule(recorder).setVideoEncoderFactory(new DefaultVideoEncoderFactory(egl.getEglBaseContext(), true, true)).setVideoDecoderFactory(new DefaultVideoDecoderFactory(egl.getEglBaseContext())).createPeerConnectionFactory();
    projection = getSystemService(MediaProjectionManager.class).getMediaProjection(Activity.RESULT_OK, data); projection.registerCallback(revoked, main);
    if (video) {
      measure(); frames = SurfaceTextureHelper.create("HushScreen", egl.getEglBaseContext()); videoSource = factory.createVideoSource(false);
      frames.startListening(f -> { drawn++; if (videoSource != null) videoSource.getCapturerObserver().onFrameCaptured(f); }); canvas = new Surface(frames.getSurfaceTexture()); videoSource.getCapturerObserver().onCapturerStarted(true); turn();
      videoTrack = factory.createVideoTrack("screen", videoSource); getSystemService(DisplayManager.class).registerDisplayListener(turned, main); seen = -1; main.postDelayed(refresh, 1500);
    }
    if (sound && Build.VERSION.SDK_INT >= 29) {
      // What other apps play: music, videos, games. Phone calls and voice chats aren't included, and apps can refuse.
      HushPlayback.capture = new AudioPlaybackCaptureConfiguration.Builder(projection).addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN).build();
      MediaConstraints c = new MediaConstraints(); for (String k : new String[] {"googEchoCancellation", "googAutoGainControl", "googNoiseSuppression", "googHighpassFilter"}) c.mandatory.add(new MediaConstraints.KeyValuePair(k, "false"));
      audioSource = factory.createAudioSource(c); audioTrack = factory.createAudioTrack("sound", audioSource);
    }
  }

  // ---- Hush: only who wants to watch, and the introductions between the phones
  private void connect(String ticket) throws Exception {
    IO.Options o = new IO.Options(); o.auth = Collections.singletonMap("share", ticket); o.transports = new String[] {"websocket"}; o.forceNew = true; o.reconnectionDelay = 500; o.reconnectionDelayMax = 4000;
    final Socket s = socket = IO.socket(BuildConfig.SERVER, o);
    s.on(Socket.EVENT_CONNECT, a -> main.post(() -> { if (s == socket) start(s); }));
    s.on(Socket.EVENT_CONNECT_ERROR, a -> main.post(() -> { if (s != socket) return; String why = a.length > 0 && a[0] instanceof JSONObject ? ((JSONObject) a[0]).optString("message") : ""; Log.w(TAG, "connect: " + (a.length > 0 ? a[0] : "")); if ("ended".equals(why)) end("This room has ended."); }));
    s.on("party:signal", a -> main.post(() -> { if (s == socket && a.length > 0 && a[0] instanceof JSONObject) signal((JSONObject) a[0]); }));
    s.on("share:end", a -> main.post(() -> { if (s == socket) end(null); }));
    s.on("party:gone", a -> main.post(() -> { if (s == socket) end("This room has ended."); }));
    main.postDelayed(() -> { if (s == socket && !everStarted) end("Hush couldn't be reached. Check your connection."); }, 30_000);
    s.connect();
  }
  private void start(Socket s) {
    closePeers(); // after a lost connection everyone asks again
    try {
      s.emit("share:start", new Object[] {new JSONObject().put("sound", audioTrack != null).put("video", video)}, (Ack) a -> main.post(() -> {
        if (s != socket) return; JSONObject r = a.length > 0 && a[0] instanceof JSONObject ? (JSONObject) a[0] : new JSONObject();
        if (!r.optBoolean("ok")) { end(r.optString("error", "Sharing didn't start.")); return; }
        everStarted = true; ice = servers(r.optJSONArray("ice")); note("In " + r.optString("name", "your room") + ". You can open other apps.");
      }));
    } catch (Exception e) { end("Sharing didn't start."); }
  }
  private static List<PeerConnection.IceServer> servers(JSONArray l) {
    List<PeerConnection.IceServer> out = new ArrayList<>(); if (l == null) return out;
    for (int i = 0; i < l.length(); i++) { JSONObject x = l.optJSONObject(i); if (x == null) continue; List<String> urls = new ArrayList<>(); JSONArray u = x.optJSONArray("urls"); if (u != null) for (int k = 0; k < u.length(); k++) urls.add(u.optString(k)); else urls.add(x.optString("urls")); out.add(PeerConnection.IceServer.builder(urls).setUsername(x.optString("username")).setPassword(x.optString("credential")).createIceServer()); }
    return out;
  }
  private void send(String to, JSONObject data) { try { if (socket != null) socket.emit("share:signal", new JSONObject().put("to", to).put("data", data)); } catch (Exception e) { Log.w(TAG, "send", e); } }

  private void signal(JSONObject m) {
    String from = m.optString("from"); JSONObject d = m.optJSONObject("data"); if (from.isEmpty() || d == null || !running) return;
    try {
      if (d.optBoolean("want")) { Peer old = peers.remove(from); if (old != null) old.close(); if (peers.size() >= MAX_PEOPLE) { send(from, new JSONObject().put("full", true)); return; } Peer p = new Peer(from); peers.put(from, p); p.offer(); tune(); return; }
      Peer p = peers.get(from); if (p == null) return;
      JSONObject sdp = d.optJSONObject("sdp"), c = d.optJSONObject("ice");
      if (sdp != null) p.answer(sdp.getString("sdp")); if (c != null) p.ice(new IceCandidate(c.optString("sdpMid", "0"), c.optInt("sdpMLineIndex"), c.getString("candidate")));
    } catch (Exception e) { Log.w(TAG, "signal", e); }
  }
  private void closePeers() { for (Peer p : new ArrayList<>(peers.values())) p.close(); peers.clear(); }

  /** Shares the phone's upload between everyone watching. Sound comes first. */
  private void tune() {
    int n = Math.max(1, peers.size()), rate = Math.min(3_000_000, LINE / n); double edge = n > 5 ? 640 : n > 2 ? 960 : LONG_EDGE;
    for (Peer p : peers.values()) for (RtpSender s : p.pc.getSenders()) {
      MediaStreamTrack t = s.track(); if (t == null) continue; boolean v = "video".equals(t.kind()); RtpParameters q = s.getParameters(); if (q == null || q.encodings.isEmpty()) continue;
      q.encodings.get(0).maxBitrateBps = v ? rate : 160_000; if (v) { q.encodings.get(0).scaleResolutionDownBy = Math.max(1, Math.max(width, height) / edge); q.degradationPreference = RtpParameters.DegradationPreference.BALANCED; } s.setParameters(q);
    }
  }

  private class Peer {
    final String to; final PeerConnection pc; private final List<IceCandidate> waiting = new ArrayList<>(); private boolean answered, closed;
    Peer(String to) {
      this.to = to; PeerConnection.RTCConfiguration c = new PeerConnection.RTCConfiguration(ice); c.sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN; c.bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE;
      pc = factory.createPeerConnection(c, new PeerConnection.Observer() {
        @Override public void onIceCandidate(IceCandidate x) { main.post(() -> { if (closed) return; try { send(Peer.this.to, new JSONObject().put("ice", new JSONObject().put("candidate", x.sdp).put("sdpMid", x.sdpMid).put("sdpMLineIndex", x.sdpMLineIndex))); } catch (Exception ignored) {} }); }
        @Override public void onConnectionChange(PeerConnection.PeerConnectionState s) { Log.i(TAG, "viewer " + s); if (s == PeerConnection.PeerConnectionState.FAILED) main.post(() -> { if (peers.get(Peer.this.to) == Peer.this) { peers.remove(Peer.this.to); close(); tune(); } }); }
        @Override public void onSignalingChange(PeerConnection.SignalingState s) {}
        @Override public void onIceConnectionChange(PeerConnection.IceConnectionState s) {}
        @Override public void onIceConnectionReceivingChange(boolean b) {}
        @Override public void onIceGatheringChange(PeerConnection.IceGatheringState s) {}
        @Override public void onIceCandidatesRemoved(IceCandidate[] l) {}
        @Override public void onAddStream(MediaStream s) {}
        @Override public void onRemoveStream(MediaStream s) {}
        @Override public void onDataChannel(DataChannel d) {}
        @Override public void onRenegotiationNeeded() {}
        @Override public void onAddTrack(RtpReceiver r, MediaStream[] s) {}
      });
      if (pc == null) throw new IllegalStateException("no connection");
      RtpTransceiver.RtpTransceiverInit out = new RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, Collections.singletonList("hush"));
      if (videoTrack != null) pc.addTransceiver(videoTrack, out); if (audioTrack != null) pc.addTransceiver(audioTrack, out);
    }
    void offer() {
      pc.createOffer(new Sdp() { @Override public void onCreateSuccess(SessionDescription s) { main.post(() -> { if (closed) return; pc.setLocalDescription(new Sdp() { @Override public void onSetSuccess() { main.post(() -> { if (closed) return; try { send(to, new JSONObject().put("sdp", new JSONObject().put("type", "offer").put("sdp", s.description))); } catch (Exception ignored) {} tune(); }); } }, s); }); } }, new MediaConstraints());
    }
    void answer(String sdp) { pc.setRemoteDescription(new Sdp() { @Override public void onSetSuccess() { main.post(() -> { if (closed) return; answered = true; for (IceCandidate c : waiting) pc.addIceCandidate(c); waiting.clear(); tune(); }); } }, new SessionDescription(SessionDescription.Type.ANSWER, sdp)); }
    void ice(IceCandidate c) { if (answered) pc.addIceCandidate(c); else waiting.add(c); }
    void close() { if (closed) return; closed = true; pc.dispose(); }
  }
  private static class Sdp implements SdpObserver {
    @Override public void onCreateSuccess(SessionDescription s) {}
    @Override public void onSetSuccess() {}
    @Override public void onCreateFailure(String e) { Log.w(TAG, "offer: " + e); }
    @Override public void onSetFailure(String e) { Log.w(TAG, "description: " + e); }
  }

  // ---- The end
  private void end(String why) {
    if (ending) return; ending = true; if (why != null) Toast.makeText(this, why, Toast.LENGTH_LONG).show();
    if (running) release(); stopForeground(STOP_FOREGROUND_REMOVE); stopSelf();
  }
  private void release() {
    running = false; Socket s = socket; socket = null; if (s != null) { if (s.connected()) s.emit("share:stop", new JSONObject()); main.postDelayed(() -> { s.off(); s.disconnect(); }, 400); }
    main.removeCallbacks(refresh); try { getSystemService(DisplayManager.class).unregisterDisplayListener(turned); } catch (Exception ignored) {}
    closePeers(); if (mirror != null) { mirror.release(); mirror = null; } if (frames != null) frames.stopListening();
    if (projection != null) { projection.unregisterCallback(revoked); projection.stop(); projection = null; }
    if (videoTrack != null) { videoTrack.dispose(); videoTrack = null; } if (videoSource != null) { videoSource.dispose(); videoSource = null; } if (audioTrack != null) { audioTrack.dispose(); audioTrack = null; } if (audioSource != null) { audioSource.dispose(); audioSource = null; }
    if (canvas != null) { canvas.release(); canvas = null; } if (frames != null) { frames.dispose(); frames = null; } if (factory != null) { factory.dispose(); factory = null; } if (recorder != null) { recorder.release(); recorder = null; } if (egl != null) { egl.release(); egl = null; }
    if (Build.VERSION.SDK_INT >= 29) HushPlayback.capture = null;
  }
  @Override public void onDestroy() { if (running) release(); super.onDestroy(); }
}
