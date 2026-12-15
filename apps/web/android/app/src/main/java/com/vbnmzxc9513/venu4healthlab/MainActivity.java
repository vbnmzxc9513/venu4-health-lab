package com.vbnmzxc9513.venu4healthlab;

import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.activity.result.ActivityResultLauncher;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;
import java.util.Set;

public class MainActivity extends BridgeActivity {
    private ActivityResultLauncher<Set<String>> healthPermissionLauncher;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(HealthConnectPlugin.class);
        registerPlugin(AuthBridgePlugin.class);
        super.onCreate(savedInstanceState);

        healthPermissionLauncher = registerForActivityResult(
            HealthConnectPlugin.createPermissionContract(),
            granted -> {
                if (getBridge() != null) {
                    PluginHandle handle = getBridge().getPlugin("HealthConnect");
                    if (handle != null && handle.getInstance() instanceof HealthConnectPlugin) {
                        ((HealthConnectPlugin) handle.getInstance()).onPermissionResult(granted);
                    }
                }
            }
        );

        dispatchAuthIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        dispatchAuthIntent(intent);
    }

    private void dispatchAuthIntent(Intent intent) {
        if (intent == null) return;
        Uri data = intent.getData();
        if (data != null && "venu4coach".equalsIgnoreCase(data.getScheme())) {
            if (getBridge() != null) {
                PluginHandle handle = getBridge().getPlugin("AuthBridge");
                if (handle != null && handle.getInstance() instanceof AuthBridgePlugin) {
                    ((AuthBridgePlugin) handle.getInstance()).handleIncomingAuthUrl(data.toString());
                }
            }
        }
    }

    public void launchHealthConnectPermissions(Set<String> permissions) {
        if (healthPermissionLauncher != null) {
            healthPermissionLauncher.launch(permissions);
        }
    }
}
