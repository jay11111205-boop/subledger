package io.github.jay11111205boop.subledger;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.CalendarContract;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.ZoneOffset;

/**
 * Hosts the interface in a WebView and provides the things a web page cannot
 * do on its own: saving a file, picking a backup to restore, and handing a
 * renewal to the calendar app.
 *
 * The app declares no permissions, including no internet permission.
 * Files are read and written only through the system file picker, and only
 * the file the person chooses.
 */
public class MainActivity extends Activity {

    private static final String PAGE = "file:///android_asset/index.html";
    private static final int REQ_EXPORT = 1;
    private static final int REQ_IMPORT = 2;
    private static final int MAX_IMPORT_BYTES = 5 * 1024 * 1024;

    private static final String STATE_EXPORT = "pendingExport";
    /** Android limits how much an activity may save, so big exports are left out. */
    private static final int MAX_SAVED_CHARS = 200 * 1024;

    private WebView web;
    private String pendingExport;
    /** A script waiting for the page, used when Android restarted the app behind the file picker. */
    private String pendingScript;
    private boolean pageReady;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) {
            pendingExport = savedInstanceState.getString(STATE_EXPORT);
        }
        createWebView();
    }

    private void createWebView() {
        pageReady = false;
        web = new WebView(this);
        web.setBackgroundColor(isNightMode() ? 0xFF111111 : Color.WHITE);
        setContentView(web);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowContentAccess(false);
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);
        settings.setSupportZoom(false);

        // Nothing outside the bundled page is ever loaded.
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageReady = true;
                if (pendingScript != null) {
                    web.evaluateJavascript(pendingScript, null);
                    pendingScript = null;
                }
            }

            // Android may stop the page's process when memory is low. Without
            // this the whole app would crash. Saved data is not affected.
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                createWebView();
                view.destroy();
                return true;
            }
        });

        web.addJavascriptInterface(new Bridge(), "Android");
        web.loadUrl(PAGE);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onPause() {
        web.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (pendingExport != null && pendingExport.length() <= MAX_SAVED_CHARS) {
            outState.putString(STATE_EXPORT, pendingExport);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        if (pageReady) {
            run("window.onNightChanged && window.onNightChanged()");
        }
    }

    private boolean isNightMode() {
        int mode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES;
    }

    /** Matches the system bars and window to the page. */
    private void paintBars(boolean dark) {
        int color = dark ? 0xFF111111 : Color.WHITE;
        Window window = getWindow();
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);
        window.getDecorView().setBackgroundColor(color);
        window.getDecorView().setSystemUiVisibility(dark ? 0
                : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
        web.setBackgroundColor(color);
    }

    private void run(String script) {
        if (pageReady) {
            web.evaluateJavascript(script, null);
        } else {
            pendingScript = script;
        }
    }

    /** Lets the page handle Back first (closing a screen), then exits. */
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.appBack ? window.appBack() : false", value -> {
            if (!"true".equals(value)) {
                finish();
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);

        if (resultCode != RESULT_OK || data == null || data.getData() == null) {
            if (requestCode == REQ_EXPORT) {
                pendingExport = null;
            }
            return;
        }

        Uri uri = data.getData();
        if (requestCode == REQ_EXPORT) {
            writeExport(uri);
        } else if (requestCode == REQ_IMPORT) {
            readImport(uri);
        }
    }

    private void writeExport(Uri uri) {
        try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
            if (out == null || pendingExport == null) {
                throw new IllegalStateException("Nothing to write");
            }
            out.write(pendingExport.getBytes(StandardCharsets.UTF_8));
            message("File saved.");
        } catch (Exception e) {
            message("Could not save the file.");
        } finally {
            pendingExport = null;
        }
    }

    private void readImport(Uri uri) {
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) {
                throw new IllegalStateException("Cannot open file");
            }
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int read;
            while ((read = in.read(chunk)) != -1) {
                buffer.write(chunk, 0, read);
                if (buffer.size() > MAX_IMPORT_BYTES) {
                    message("That file is too large to be a backup.");
                    return;
                }
            }
            String text = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
            run("window.onImportedText(" + JSONObject.quote(text) + ")");
        } catch (Exception e) {
            message("Could not read that file.");
        }
    }

    private void message(String text) {
        run("window.onNativeMessage(" + JSONObject.quote(text) + ")");
    }

    /** Methods the page can call as window.Android.something(). */
    private class Bridge {

        @JavascriptInterface
        public String getVersion() {
            try {
                PackageInfo info = getPackageManager().getPackageInfo(getPackageName(), 0);
                return info.versionName == null ? "" : info.versionName;
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean isNight() {
            return isNightMode();
        }

        @JavascriptInterface
        public void setDark(final boolean dark) {
            runOnUiThread(() -> paintBars(dark));
        }

        /** Opens the calendar app with the event filled in. Needs no permission. */
        @JavascriptInterface
        public void addToCalendar(final String title, final String date, final String rule) {
            runOnUiThread(() -> {
                try {
                    // All day events are measured in UTC.
                    long start = LocalDate.parse(date).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli();
                    Intent intent = new Intent(Intent.ACTION_INSERT, CalendarContract.Events.CONTENT_URI);
                    intent.putExtra(CalendarContract.Events.TITLE, title);
                    intent.putExtra(CalendarContract.Events.RRULE, rule);
                    intent.putExtra(CalendarContract.EXTRA_EVENT_ALL_DAY, true);
                    intent.putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start);
                    intent.putExtra(CalendarContract.EXTRA_EVENT_END_TIME, start + 86400000L);
                    startActivity(intent);
                } catch (ActivityNotFoundException e) {
                    message("No calendar app is available.");
                } catch (RuntimeException e) {
                    message("Could not open the calendar.");
                }
            });
        }

        @JavascriptInterface
        public void exportFile(final String text, final String filename, final String type) {
            runOnUiThread(() -> {
                pendingExport = text;
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType(type);
                intent.putExtra(Intent.EXTRA_TITLE, filename);
                try {
                    startActivityForResult(intent, REQ_EXPORT);
                } catch (ActivityNotFoundException e) {
                    pendingExport = null;
                    message("No file app is available to save the file.");
                }
            });
        }

        @JavascriptInterface
        public void importBackup() {
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                try {
                    startActivityForResult(intent, REQ_IMPORT);
                } catch (ActivityNotFoundException e) {
                    message("No file app is available to pick a backup.");
                }
            });
        }
    }
}
