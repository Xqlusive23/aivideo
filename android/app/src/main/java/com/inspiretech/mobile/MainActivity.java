package com.inspiretech.mobile;

import android.content.Intent;
import android.net.Uri;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

import java.util.List;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(android.os.Bundle savedInstanceState) {
        registerPlugin(CallAppsPlugin.class);
        super.onCreate(savedInstanceState);
        handleCallLinkIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleCallLinkIntent(intent);
    }

    private void handleCallLinkIntent(Intent intent) {
        if (intent == null || intent.getData() == null) return;
        Uri data = intent.getData();
        String roomId = null;
        if ("inspiretech".equals(data.getScheme()) && "call".equals(data.getHost())) {
            roomId = data.getLastPathSegment();
        } else if ("https".equals(data.getScheme())) {
            List<String> segments = data.getPathSegments();
            if (!segments.isEmpty() && "c".equals(segments.get(0))) {
                roomId = data.getLastPathSegment();
            }
        }
        if (roomId != null && roomId.matches("[A-Za-z0-9_-]{8,32}")) {
            final String script = "window.location.hash = '#/call/" + roomId + "';";
            WebView webView = getBridge().getWebView();
            webView.postDelayed(() -> webView.evaluateJavascript(script, null), 400);
        }
    }
}
