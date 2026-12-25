package io.github.jayhk.rentcalculator;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewGroup.LayoutParams;
import android.view.WindowInsets;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;

/** 앱에 들어 있는 계산기 화면(assets/index.html)을 보여 준다. 계산은 모두 그 화면의 코드가 한다. */
public final class MainActivity extends Activity {
    /** 앱 안의 파일을 웹 주소처럼 쓰기 위한 예약 주소. 실제로 접속하지 않으며, 입력값 저장과 자료 받기에 필요하다. */
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/index.html";
    /** 계산기 코드가 요구하는 가장 낮은 WebView 버전. */
    private static final int MIN_WEBVIEW = 98;

    private WebView web;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        View content = webViewVersion() < MIN_WEBVIEW ? updateNotice() : calculator();

        // 안드로이드 15부터는 화면이 상태 표시줄 밑까지 그려지므로, 가려지는 만큼 여백을 둔다.
        View statusBar = new View(this);
        statusBar.setBackgroundColor(getColor(R.color.brand));
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.addView(statusBar, new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0));
        LinearLayout.LayoutParams area = new LinearLayout.LayoutParams(LayoutParams.MATCH_PARENT, 0, 1);
        root.addView(content, area);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            int left, top, right, bottom;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                left = bars.left;
                top = bars.top;
                right = bars.right;
                bottom = bars.bottom;
            } else {
                left = insets.getSystemWindowInsetLeft();
                top = insets.getSystemWindowInsetTop();
                right = insets.getSystemWindowInsetRight();
                bottom = insets.getSystemWindowInsetBottom();
            }
            statusBar.getLayoutParams().height = top;
            area.setMargins(left, 0, right, bottom);
            view.requestLayout();
            return insets;
        });
        // 앱을 열자마자 계산기의 첫 칸이 저절로 선택되어 화면이 밀리지 않도록, 처음 초점은 바깥 틀이 갖는다.
        root.setFocusableInTouchMode(true);
        root.setDefaultFocusHighlightEnabled(false);
        root.setDescendantFocusability(ViewGroup.FOCUS_BEFORE_DESCENDANTS);
        setContentView(root);
        root.requestFocus();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }

    /** 휴대폰에 설치된 WebView의 주 버전. 알 수 없으면 0. */
    private static int webViewVersion() {
        PackageInfo info = WebView.getCurrentWebViewPackage();
        if (info == null || info.versionName == null) return 0;
        try {
            return Integer.parseInt(info.versionName.split("\\.")[0]);
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private View updateNotice() {
        TextView text = new TextView(this);
        int padding = Math.round(28 * getResources().getDisplayMetrics().density);
        text.setText(R.string.update_webview);
        text.setTextSize(17);
        text.setTextColor(getColor(R.color.ink));
        text.setGravity(Gravity.CENTER);
        text.setPadding(padding, padding, padding, padding);
        return text;
    }

    @SuppressLint("SetJavaScriptEnabled") // 앱에 들어 있는 파일만 실행하고, 앱 안에서는 다른 주소로 이동하지 않는다
    private View calculator() {
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debuggable);

        web = new WebView(this);
        web.setBackgroundColor(getColor(R.color.page));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return HOST.equals(request.getUrl().getHost()) ? asset(request.getUrl().getPath()) : null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                // 계산근거의 링크를 누르면 휴대폰의 브라우저로 연다. 앱 화면은 계산기를 벗어나지 않는다
                if (request.hasGesture() && "https".equals(request.getUrl().getScheme())) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
                    } catch (ActivityNotFoundException e) {
                        Toast.makeText(MainActivity.this, R.string.no_browser, Toast.LENGTH_LONG).show();
                    }
                }
                return true;
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                recreate(); // 메모리 부족 등으로 화면이 죽으면 다시 연다. 입력값은 저장되어 있다
                return true;
            }
        });
        web.loadUrl(HOME);
        return web;
    }

    private WebResourceResponse asset(String path) {
        try {
            if ("/index.html".equals(path)) {
                InputStream html = getAssets().open("index.html");
                return new WebResourceResponse("text/html", "UTF-8", html);
            }
        } catch (IOException e) {
            // 아래의 404로 처리한다
        }
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", null,
                new ByteArrayInputStream(new byte[0]));
    }
}
