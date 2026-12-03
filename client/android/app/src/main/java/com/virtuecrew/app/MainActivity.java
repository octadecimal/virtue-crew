package com.virtuecrew.app;

import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeSessionPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    protected void load() {
        super.load();
        Uri app = Uri.parse(bridge.getAppUrl());
        bridge.setWebViewClient(new BridgeWebViewClient(bridge) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri target = request.getUrl();
                // Capacitor's same-host allowance omits the port.
                if (app.getHost().equalsIgnoreCase(target.getHost()) && target.getPort() != app.getPort()) return true;
                return super.shouldOverrideUrlLoading(view, request);
            }
        });
    }
}
