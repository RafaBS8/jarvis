package app.jarvis.phone;

import android.Manifest;
import android.app.Activity;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.IOException;
import org.json.JSONObject;

/**
 * Jarvis's page, full screen, with the screen kept on. Almost everything lives
 * in that page, which comes from the computer, so updating Jarvis there updates
 * the phone too. This app adds what a page cannot do: find the computer, and
 * use the phone's speech recogniser.
 */
public final class MainActivity extends Activity implements Tunnel.Listener, Speech.Page {
    private static final String HOME = "http://127.0.0.1:" + Tunnel.PORT + "/";

    private FrameLayout root;
    private View waiting;
    private WebView web;
    private Tunnel tunnel;
    private Speech speech;
    private boolean failed;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.rgb(3, 5, 7));
        setContentView(root);
        waiting = waitingScreen();
        root.addView(waiting);

        speech = new Speech(this, this);
        tunnel = new Tunnel(memory().getString("host", null), this);
        try {
            tunnel.open();
        } catch (IOException e) {
            // Another copy still holds the port, which cannot last.
            finish();
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            // The page opens once this is answered, whatever the answer.
            requestPermissions(new String[] {Manifest.permission.RECORD_AUDIO}, 1);
        } else {
            tunnel.search();
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        tunnel.search();
    }

    private SharedPreferences memory() {
        return getSharedPreferences("jarvis", MODE_PRIVATE);
    }

    // ------------------------------------------------------------- the page

    @Override public void found(final String host) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (isDestroyed()) return;
                memory().edit().putString("host", host).apply();
                // An open page reconnects by itself.
                if (web == null) openPage();
            }
        });
    }

    private void openPage() {
        failed = false;
        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(3, 5, 7));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        web.addJavascriptInterface(new ForPage(), "JarvisApp");
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(PermissionRequest request) {
                boolean ours = HOME.startsWith(request.getOrigin().toString());
                for (String what : request.getResources()) {
                    if (ours && PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(what)
                        && checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[] {what});
                        return;
                    }
                }
                request.deny();
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                Uri to = request.getUrl();
                return !to.toString().startsWith(HOME);
            }

            @Override public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) failed = true;
            }

            @Override public void onPageFinished(WebView v, String url) {
                if (failed) {
                    closePage();
                    tunnel.search();
                } else {
                    waiting.setVisibility(View.GONE);
                }
            }

            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail detail) {
                closePage();
                tunnel.search();
                return true;
            }
        });
        root.addView(web, 0);
        web.loadUrl(HOME);
    }

    private void closePage() {
        if (web == null) return;
        speech.cancel();
        waiting.setVisibility(View.VISIBLE);
        final WebView old = web;
        web = null;
        root.removeView(old);
        // Not from inside one of its own callbacks.
        root.post(new Runnable() {
            @Override public void run() { old.destroy(); }
        });
    }

    /** What the page can ask of the phone: window.JarvisApp. */
    private final class ForPage {
        @JavascriptInterface public void listen(final String language) {
            runOnUiThread(new Runnable() {
                @Override public void run() { speech.listen(language); }
            });
        }

        @JavascriptInterface public void cancelListen() {
            runOnUiThread(new Runnable() {
                @Override public void run() { speech.cancel(); }
            });
        }

        @JavascriptInterface public void speak(final String text, final String language) {
            runOnUiThread(new Runnable() {
                @Override public void run() { speech.speak(text, language); }
            });
        }

        @JavascriptInterface public void stopSpeaking() {
            runOnUiThread(new Runnable() {
                @Override public void run() { speech.quiet(); }
            });
        }

        @JavascriptInterface public String deviceName() {
            return Build.MANUFACTURER + " " + Build.MODEL;
        }
    }

    @Override public void tell(final String event, final String text) {
        runOnUiThread(new Runnable() {
            @Override public void run() {
                if (web == null) return;
                web.evaluateJavascript(
                    "jarvisApp(" + JSONObject.quote(event) + "," + JSONObject.quote(text) + ")", null);
            }
        });
    }

    // ---------------------------------------------------- while it is searching

    private View waitingScreen() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        int edge = dp(28);
        box.setPadding(edge, edge, edge, edge);
        box.addView(label(getString(R.string.searching), 22, Color.rgb(224, 166, 60)));
        box.addView(label(getString(R.string.help), 16, Color.rgb(139, 148, 156)));

        final EditText address = new EditText(this);
        address.setHint("192.168.1.20");
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setGravity(Gravity.CENTER);
        box.addView(address, new LinearLayout.LayoutParams(dp(260), ViewGroup.LayoutParams.WRAP_CONTENT));

        final Button go = new Button(this);
        go.setText(R.string.connect);
        go.setOnClickListener(new View.OnClickListener() {
            @Override public void onClick(View v) {
                final String typed = address.getText().toString();
                go.setEnabled(false);
                new Thread(new Runnable() {
                    @Override public void run() {
                        final boolean there = tunnel.use(typed);
                        runOnUiThread(new Runnable() {
                            @Override public void run() {
                                go.setEnabled(true);
                                if (!there) address.setError(typed);
                            }
                        });
                    }
                }).start();
            }
        });
        box.addView(go, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return box;
    }

    private TextView label(String text, int size, int colour) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
        t.setTextColor(colour);
        t.setGravity(Gravity.CENTER);
        t.setPadding(0, 0, 0, dp(16));
        t.setMaxWidth(dp(520));
        return t;
    }

    private int dp(int n) {
        return Math.round(n * getResources().getDisplayMetrics().density);
    }

    // ------------------------------------------------------------ the screen

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (!focused) return;
        // Full screen; a swipe from the edge brings the bars back for a moment.
        getWindow().getDecorView().setSystemUiVisibility(
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
    }

    @Override protected void onDestroy() {
        super.onDestroy();
        if (tunnel != null) tunnel.close();
        if (speech != null) speech.close();
        if (web != null) web.destroy();
        web = null;
    }
}
