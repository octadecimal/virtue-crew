package com.virtuecrew.app;

import android.webkit.CookieManager;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "NativeSession")
public class NativeSessionPlugin extends Plugin {
    @PluginMethod
    public void flush(PluginCall call) {
        // A force-stop can happen before WebView writes a new session cookie to disk.
        CookieManager.getInstance().flush();
        call.resolve();
    }
}
