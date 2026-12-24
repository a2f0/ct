package net.a2f0.ct;

import android.os.Build;
import android.os.Bundle;
import androidx.core.view.WindowCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(PasswordManagerPlugin.class);
        super.onCreate(savedInstanceState);
        // Unlike androidx.activity's EdgeToEdge, this leaves the bars' icon color
        // alone. EdgeToEdge resets it to the system theme on every configuration
        // change, against the color src/systemBars.ts chose.
        WindowCompat.enableEdgeToEdge(getWindow());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // The page scrolls behind the navigation buttons.
            getWindow().setNavigationBarContrastEnforced(true);
        }
        // Capacitor only logs that the WebView is older than minWebViewVersion.
        // Its server.errorPath is no substitute: iOS also loads that page after
        // every canceled navigation.
        if (bridge != null && !bridge.isMinimumWebViewInstalled()) {
            bridge.getWebView().loadUrl(bridge.getLocalUrl() + "/outdated-webview.html");
        }
    }
}
