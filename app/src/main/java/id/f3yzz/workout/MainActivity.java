package id.f3yzz.workout;

import android.Manifest;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/** Menampilkan aplikasi web dari assets dan menyediakan fitur Android lewat "AndroidApp". */
public class MainActivity extends Activity {
    // Alamat ini menentukan lokasi IndexedDB. Jangan diubah, nanti data lama tidak terbaca.
    private static final String HOST = "appassets.androidplatform.net";
    private static final int PICK_FILE = 1, SAVE_FILE = 2, ASK_NOTIFY = 3;

    static volatile boolean visible;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private String pendingBackup;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.bg));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        web.addJavascriptInterface(new Bridge(), "AndroidApp");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return asset(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !HOST.equals(request.getUrl().getHost());
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                // Banyak pengelola file tidak mengenali tipe JSON, jadi terima semua file.
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                startActivityForResult(intent, PICK_FILE);
                return true;
            }
        });
        setContentView(web);
        web.loadUrl("https://" + HOST + "/index.html");
    }

    private WebResourceResponse asset(Uri url) {
        String path = url.getPath();
        if (!HOST.equals(url.getHost()) || path == null || path.contains("..")) return notFound();
        String type = path.endsWith(".html") ? "text/html"
                : path.endsWith(".js") ? "text/javascript"
                : path.endsWith(".css") ? "text/css"
                : path.endsWith(".json") ? "application/json"
                : path.endsWith(".png") ? "image/png"
                : path.endsWith(".woff") ? "font/woff" : "application/octet-stream";
        try {
            return new WebResourceResponse(type, "UTF-8", getAssets().open("www" + path));
        } catch (IOException e) {
            return notFound();
        }
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null,
                new ByteArrayInputStream(new byte[0]));
    }

    private void js(String code) {
        web.evaluateJavascript(code, null);
    }

    @Override
    protected void onResume() {
        super.onResume();
        visible = true;
        getSystemService(NotificationManager.class).cancel(TimerReceiver.ID);
    }

    @Override
    protected void onPause() {
        visible = false;
        super.onPause();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("window.appBack ? window.appBack() : false", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (request == PICK_FILE && fileCallback != null) {
            fileCallback.onReceiveValue(uri == null ? null : new Uri[]{uri});
            fileCallback = null;
        } else if (request == SAVE_FILE) {
            boolean ok = false;
            if (uri != null && pendingBackup != null) {
                try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                    out.write(pendingBackup.getBytes(StandardCharsets.UTF_8));
                    ok = true;
                } catch (IOException | RuntimeException e) {
                    Toast.makeText(this, "Gagal menyimpan backup", Toast.LENGTH_LONG).show();
                }
            }
            pendingBackup = null;
            js("window.backupResult && window.backupResult(" + ok + ")");
        }
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        js("window.permissionChanged && window.permissionChanged()");
    }

    private PendingIntent alarmIntent(boolean sound, boolean vibrate) {
        Intent intent = new Intent(this, TimerReceiver.class)
                .putExtra("sound", sound).putExtra("vibrate", vibrate);
        return PendingIntent.getBroadcast(this, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** Metode di sini dipanggil dari JavaScript, di luar thread UI. */
    private class Bridge {
        @JavascriptInterface
        public void scheduleAlarm(double endAt, boolean sound, boolean vibrate) {
            AlarmManager alarms = getSystemService(AlarmManager.class);
            PendingIntent fire = alarmIntent(sound, vibrate);
            if (Build.VERSION.SDK_INT >= 31 && !alarms.canScheduleExactAlarms()) {
                alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, (long) endAt, fire);
                return;
            }
            PendingIntent open = PendingIntent.getActivity(MainActivity.this, 1,
                    new Intent(MainActivity.this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
            alarms.setAlarmClock(new AlarmManager.AlarmClockInfo((long) endAt, open), fire);
        }

        @JavascriptInterface
        public void cancelAlarm() {
            getSystemService(AlarmManager.class).cancel(alarmIntent(true, true));
        }

        @JavascriptInterface
        public String notificationPermission() {
            if (getSystemService(NotificationManager.class).areNotificationsEnabled()) return "granted";
            boolean asked = getPreferences(MODE_PRIVATE).getBoolean("asked", false);
            return Build.VERSION.SDK_INT >= 33 && !asked ? "default" : "denied";
        }

        @JavascriptInterface
        public void requestNotifications() {
            if (Build.VERSION.SDK_INT < 33) return;
            getPreferences(MODE_PRIVATE).edit().putBoolean("asked", true).apply();
            runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTIFY));
        }

        @JavascriptInterface
        public void keepScreenOn(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void saveBackup(String fileName, String content) {
            runOnUiThread(() -> {
                pendingBackup = content;
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("application/json")
                        .putExtra(Intent.EXTRA_TITLE, fileName);
                startActivityForResult(intent, SAVE_FILE);
            });
        }
    }
}
