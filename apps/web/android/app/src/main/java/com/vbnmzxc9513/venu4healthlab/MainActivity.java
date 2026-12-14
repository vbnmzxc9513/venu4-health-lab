package com.vbnmzxc9513.venu4healthlab;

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
    }

    public void launchHealthConnectPermissions(Set<String> permissions) {
        if (healthPermissionLauncher != null) {
            healthPermissionLauncher.launch(permissions);
        }
    }
}
