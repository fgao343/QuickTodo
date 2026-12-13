package com.quicktodo.app

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.app.NotificationManagerCompat
import java.lang.ref.WeakReference

class MainActivity : TauriActivity() {
  override val handleBackNavigation: Boolean = false
  private var appWebView: WebView? = null

  companion object {
    private val mainHandler = Handler(Looper.getMainLooper())
    @Volatile
    private var activeWebViewRef: WeakReference<WebView>? = null

    fun notifyPendingCheckinsUpdated() {
      mainHandler.post {
        val wv = activeWebViewRef?.get() ?: return@post
        try {
          wv.evaluateJavascript(
            "(function(){ if (typeof window.__quicktodoDrainPendingCheckins === 'function') { window.__quicktodoDrainPendingCheckins(); } })()",
            null
          )
        } catch (_: Exception) {
        }
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val wv = appWebView
        if (wv == null) {
          moveTaskToBack(true)
          return
        }
        wv.evaluateJavascript(
          "(function(){ return typeof window.__quicktodoHandleBack === 'function' ? window.__quicktodoHandleBack() : false; })()"
        ) { result ->
          if (result?.trim() != "true") {
            runOnUiThread {
              moveTaskToBack(true)
            }
          }
        }
      }
    })
  }

  @SuppressLint("JavascriptInterface")
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    appWebView = webView
    activeWebViewRef = WeakReference(webView)
    webView.addJavascriptInterface(AndroidSettingsBridge(this), "QuickTodoAndroid")
  }

  override fun onResume() {
    super.onResume()
    notifyPendingCheckinsUpdated()
  }

  override fun onDestroy() {
    if (activeWebViewRef?.get() === appWebView) {
      activeWebViewRef = null
    }
    super.onDestroy()
  }
}

class AndroidSettingsBridge(private val activity: Activity) {

  private fun startIntentSafely(intent: Intent, fallbackToDetails: Boolean = true) {
    activity.runOnUiThread {
      try {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        activity.startActivity(intent)
      } catch (_: Exception) {
        if (fallbackToDetails) {
          openAppDetailsInternal()
        }
      }
    }
  }

  private fun openAppDetailsInternal() {
    try {
      val details = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${activity.packageName}")
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      activity.startActivity(details)
    } catch (_: Exception) {
    }
  }

  @JavascriptInterface
  fun openNotificationSettings() {
    val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
      }
    } else {
      Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
        data = Uri.parse("package:${activity.packageName}")
      }
    }
    startIntentSafely(intent)
  }

  @JavascriptInterface
  fun openReminderChannelSettings() {
    ReminderAlarmHelper.ensureChannel(activity.applicationContext)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val intent = Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
        putExtra(Settings.EXTRA_CHANNEL_ID, ReminderAlarmHelper.CHANNEL_ID)
      }
      startIntentSafely(intent)
    } else {
      openNotificationSettings()
    }
  }

  @JavascriptInterface
  fun openBatterySettings() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      val pm = activity.getSystemService(Context.POWER_SERVICE) as? PowerManager
      val ignoring = pm?.isIgnoringBatteryOptimizations(activity.packageName) == true
      if (!ignoring) {
        val req = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
          data = Uri.parse("package:${activity.packageName}")
        }
        startIntentSafely(req)
        return
      }
      openAppDetailsSettings()
    } else {
      openAppDetailsSettings()
    }
  }

  @JavascriptInterface
  fun openExactAlarmSettings() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
        data = Uri.parse("package:${activity.packageName}")
      }
      startIntentSafely(intent)
    } else {
      openAppDetailsSettings()
    }
  }

  @JavascriptInterface
  fun openFullScreenIntentSettings() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
        data = Uri.parse("package:${activity.packageName}")
      }
      startIntentSafely(intent)
    } else {
      openReminderChannelSettings()
    }
  }

  @JavascriptInterface
  fun openAppDetailsSettings() {
    activity.runOnUiThread {
      openAppDetailsInternal()
    }
  }

  private fun resolveDefaultBrowserPackage(): String? {
    return try {
      val pm = activity.packageManager
      val probe = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com")).apply {
        addCategory(Intent.CATEGORY_BROWSABLE)
      }
      val resolved = pm.resolveActivity(probe, PackageManager.MATCH_DEFAULT_ONLY)
      val pkg = resolved?.activityInfo?.packageName
      if (!pkg.isNullOrBlank() && pkg != "android" && !pkg.contains("resolver", ignoreCase = true)) {
        return pkg
      }
      val candidates = pm.queryIntentActivities(probe, PackageManager.MATCH_ALL)
      candidates
        .mapNotNull { it.activityInfo?.packageName }
        .firstOrNull { it != "android" && !it.contains("resolver", ignoreCase = true) }
    } catch (_: Exception) {
      null
    }
  }

  @JavascriptInterface
  fun openExternalUrl(url: String) {
    val clean = url.trim()
    if (!clean.startsWith("https://") && !clean.startsWith("http://")) return
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(clean)).apply {
      addCategory(Intent.CATEGORY_BROWSABLE)
      val browserPkg = resolveDefaultBrowserPackage()
      if (!browserPkg.isNullOrBlank()) {
        setPackage(browserPkg)
      }
    }
    startIntentSafely(intent, fallbackToDetails = false)
  }

  @JavascriptInterface
  fun syncRemindersJson(itemsJson: String): Int {
    return ReminderAlarmHelper.syncAllFromJson(activity.applicationContext, itemsJson)
  }

  @JavascriptInterface
  fun syncWebDavConfigJson(configJson: String) {
    ReminderAlarmHelper.saveWebDavConfigJson(activity.applicationContext, configJson)
  }

  @JavascriptInterface
  fun consumePendingCheckinsJson(): String {
    return ReminderAlarmHelper.consumePendingCheckinsJson(activity.applicationContext)
  }

  @JavascriptInterface
  fun setReminderSound(soundId: String) {
    ReminderAlarmHelper.setReminderSound(activity.applicationContext, soundId)
  }

  @JavascriptInterface
  fun previewReminderSound(soundId: String) {
    ReminderAlarmHelper.previewSoundBriefly(activity.applicationContext, soundId)
  }

  @JavascriptInterface
  fun scheduleTestReminder(delaySeconds: Int): String {
    val sec = delaySeconds.coerceIn(3, 300)
    val triggerAt = System.currentTimeMillis() + sec * 1000L
    val mode = ReminderAlarmHelper.scheduleSingleAlarm(
      activity.applicationContext,
      888888,
      "test_alarm",
      "⏰ QuickTodo 提醒测试",
      "药A · 每次 2 粒（铃声、弹窗与通知栏打卡测试）🎉",
      "",
      "测试",
      "每次 2 粒",
      triggerAt
    )
    val snd = ReminderAlarmHelper.getReminderSoundLabel(activity.applicationContext)
    val vol = ReminderAlarmHelper.getAlarmVolumeHint(activity.applicationContext)
    return "已注册 ${sec} 秒测试（${mode} · 铃声：${snd} · ${vol}），现在可锁屏或等待"
  }

  @JavascriptInterface
  fun getPermissionStatusJson(): String {
    val notifEnabled = try {
      NotificationManagerCompat.from(activity).areNotificationsEnabled()
    } catch (_: Exception) {
      true
    }

    val ignoringBattery = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      try {
        val pm = activity.getSystemService(Context.POWER_SERVICE) as? PowerManager
        pm?.isIgnoringBatteryOptimizations(activity.packageName) == true
      } catch (_: Exception) {
        false
      }
    } else {
      true
    }

    val exactAlarm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      try {
        val am = activity.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        am?.canScheduleExactAlarms() == true
      } catch (_: Exception) {
        true
      }
    } else {
      true
    }

    val fullScreenAllowed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      try {
        val nm = activity.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        nm?.canUseFullScreenIntent() == true
      } catch (_: Exception) {
        false
      }
    } else {
      true
    }

    return """{"notificationsEnabled":$notifEnabled,"ignoringBattery":$ignoringBattery,"exactAlarmAllowed":$exactAlarm,"fullScreenIntentAllowed":$fullScreenAllowed}"""
  }
}
