package com.agent2api.mobile;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.content.Intent;

import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.agent2api.platform.LocalGatewayPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /**
     * 通知权限的请求码。数值本身无意义，只要不和别的请求撞。
     * 10762 与 GatewayForegroundService.NOTIFICATION_ID 同源（好排查）。
     */
    private static final int REQUEST_POST_NOTIFICATIONS = 10762;

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && intent.getData() != null) MobileBrowserAuthPlugin.receiveCallback(intent.getData().toString());
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApkUpdaterPlugin.class);
        registerPlugin(ImageSaverPlugin.class);
        registerPlugin(ExternalUrlPlugin.class);
        registerPlugin(LocalGatewayPlugin.class);
        registerPlugin(MobileBrowserLoginPlugin.class);
        registerPlugin(MobileBrowserAuthPlugin.class);
        super.onCreate(savedInstanceState);

        // 只申请权限，**不**在这里启动本机网关。
        // 网关是「用户明确要开」的东西：由 UI 调
        // GatewayForegroundService.start(context, home, ui, port) 触发，
        // 启动即弹常驻通知。放到 onCreate 里自动起，等于一开 App 就常驻，
        // 用户既没同意也没法预期。
        if (getIntent() != null && getIntent().getData() != null) {
            String uri = getIntent().getData().toString();
            getSharedPreferences("a2a_browser_auth", MODE_PRIVATE).edit().putString("pending_callback", uri).apply();
            MobileBrowserAuthPlugin.receiveCallback(uri);
        }
        requestNotificationPermissionIfNeeded();
    }

    /**
     * Android 13（API 33）起通知是运行时权限。前台服务不获批也起得来，
     * 但通知不显示 —— 而「网关在跑」这条明示正是前台服务存在的理由，
     * 所以启动时就问一次。
     *
     * 用户拒绝不阻塞任何东西：服务仍能启动，只是没有可见通知；
     * 再次启动 App 时会重新走到这里（系统不再弹窗时由用户去设置里开）。
     */
    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return; // API 32 及以下没有这条权限，通知默认可见
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        ActivityCompat.requestPermissions(
                this,
                new String[]{Manifest.permission.POST_NOTIFICATIONS},
                REQUEST_POST_NOTIFICATIONS);
    }
}
