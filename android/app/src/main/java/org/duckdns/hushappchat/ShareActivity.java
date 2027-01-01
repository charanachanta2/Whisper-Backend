package org.duckdns.hushappchat;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.widget.Toast;
import java.util.ArrayList;

/** Asks for the permissions and for Android's own "share your screen?" question, then hands over to ShareService and disappears. */
public class ShareActivity extends Activity {
  private static final int PERMISSIONS = 1, CAPTURE = 2;
  private String ticket;
  private boolean video;

  @Override protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    Uri link = getIntent().getData();
    ticket = link == null ? null : link.getQueryParameter("t");
    video = link != null && !"0".equals(link.getQueryParameter("v"));
    if (ticket == null || !ticket.matches("[0-9a-f]{40,64}")) { finish(); return; }
    if (saved != null) return; // already asking
    ArrayList<String> want = new ArrayList<>();
    if (Build.VERSION.SDK_INT >= 29 && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) want.add(Manifest.permission.RECORD_AUDIO);
    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) want.add(Manifest.permission.POST_NOTIFICATIONS);
    if (want.isEmpty()) ask(); else requestPermissions(want.toArray(new String[0]), PERMISSIONS);
  }

  @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
    if (code != PERMISSIONS) return;
    if (!video && !ShareService.canHear(this)) { bye(Build.VERSION.SDK_INT < 29 ? "Sharing sound needs Android 10 or newer." : "Sharing sound needs the audio permission. Hush doesn't use your microphone for this."); return; }
    ask();
  }

  private void ask() {
    if (!video && !ShareService.canHear(this)) { bye("Sharing sound needs Android 10 or newer."); return; }
    MediaProjectionManager m = getSystemService(MediaProjectionManager.class);
    // The whole screen, so other apps can be opened while sharing.
    Intent question = Build.VERSION.SDK_INT >= 34 ? m.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) : m.createScreenCaptureIntent();
    try { startActivityForResult(question, CAPTURE); } catch (Exception e) { bye("This phone doesn't allow sharing the screen."); }
  }

  @Override protected void onActivityResult(int code, int result, Intent data) {
    super.onActivityResult(code, result, data);
    if (code != CAPTURE) return;
    if (result == RESULT_OK && data != null) startForegroundService(new Intent(this, ShareService.class).putExtra("ticket", ticket).putExtra("video", video).putExtra("data", data));
    finish();
  }

  private void bye(String why) { Toast.makeText(this, why, Toast.LENGTH_LONG).show(); finish(); }
}
