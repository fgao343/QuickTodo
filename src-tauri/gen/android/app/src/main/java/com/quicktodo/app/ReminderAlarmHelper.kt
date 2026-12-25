package com.quicktodo.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Base64
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream
import kotlin.math.PI
import kotlin.math.asin
import kotlin.math.exp
import kotlin.math.sin

object ReminderAlarmHelper {
  const val CHANNEL_ID = "quicktodo_alarm_reminders_v4"
  private const val PREFS_NAME = "quicktodo_native_alarms"
  private const val KEY_ALARMS_JSON = "alarms_json"
  private const val KEY_MED_PLANS_JSON = "med_plans_json"
  private const val KEY_MED_PLANS_DATE = "med_plans_date"
  private const val KEY_PENDING_CHECKINS = "pending_checkins_json"
  private const val KEY_REMINDER_SOUND = "reminder_sound_id"
  private const val KEY_WEBDAV_CONFIG = "webdav_config_json"
  private const val KEY_FIRED_NOTIFS_JSON = "fired_notifs_json"
  private const val KEY_SNOOZED_ALARMS_JSON = "snoozed_alarms_json"
  private const val REPEAT_RULE_MED_SLOT = "med_slot"

  const val EXTRA_NOTIF_ID = "qt_notif_id"
  const val EXTRA_TODO_ID = "qt_todo_id"
  const val EXTRA_TITLE = "qt_title"
  const val EXTRA_BODY = "qt_body"
  const val EXTRA_REPEAT_RULE = "qt_repeat_rule"
  const val EXTRA_SLOT = "qt_slot"
  const val EXTRA_DOSAGE = "qt_dosage"
  const val EXTRA_TRIGGER_MS = "qt_trigger_ms"
  const val EXTRA_DATE_KEY = "qt_date_key"

  const val ACTION_MED_CHECKIN_PREFIX = "com.quicktodo.app.ACTION_MED_CHECKIN_"
  const val ACTION_MED_SNOOZE_PREFIX = "com.quicktodo.app.ACTION_MED_SNOOZE_"

  private val mainHandler = Handler(Looper.getMainLooper())
  private var activePlayer: MediaPlayer? = null
  private var activeFocusRequest: AudioFocusRequest? = null
  private var activePlayToken: Long = 0L
  private var activeIsLooping: Boolean = false
  @Volatile
  internal var activeForegroundNotifId: Int = -1
  @Volatile
  internal var removeForegroundOnDestroy: Boolean = false

  fun setReminderSound(context: Context, soundId: String) {
    val clean = when (soundId.trim().lowercase(Locale.US)) {
      "chime", "bell", "digital", "soft", "system", "mute" -> soundId.trim().lowercase(Locale.US)
      else -> "chime"
    }
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_REMINDER_SOUND, clean)
      .apply()
  }

  fun getReminderSound(context: Context): String {
    return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .getString(KEY_REMINDER_SOUND, "chime") ?: "chime"
  }

  fun getReminderSoundLabel(context: Context): String {
    return when (getReminderSound(context)) {
      "bell" -> "明亮铃铛"
      "digital" -> "电子闹钟"
      "soft" -> "温柔轻提示"
      "system" -> "系统默认"
      "mute" -> "静音"
      else -> "清脆风铃"
    }
  }

  fun getAlarmVolumeHint(context: Context): String {
    return try {
      val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      val alarmCur = am.getStreamVolume(AudioManager.STREAM_ALARM)
      val alarmMax = am.getStreamMaxVolume(AudioManager.STREAM_ALARM)
      "闹钟音量 $alarmCur/$alarmMax"
    } catch (_: Exception) {
      ""
    }
  }

  private fun synthesizeSoundPcm(soundId: String): ShortArray {
    val sr = 16000
    val totalSecs = when (soundId) {
      "soft" -> 1.4
      "digital" -> 1.6
      else -> 2.1
    }
    val buf = ShortArray((sr * totalSecs).toInt())

    fun addTone(freq: Double, startSec: Double, durSec: Double, wave: String, vol: Double) {
      val s0 = (startSec * sr).toInt().coerceAtLeast(0)
      val s1 = ((startSec + durSec) * sr).toInt().coerceAtMost(buf.size)
      val len = (s1 - s0).coerceAtLeast(1)
      for (i in s0 until s1) {
        val t = (i - s0).toDouble() / sr
        val frac = (i - s0).toDouble() / len
        val env = if (frac < 0.05) frac / 0.05 else exp(-3.8 * (frac - 0.05))
        val phase = 2.0 * PI * freq * t
        val raw = when (wave) {
          "square" -> if (sin(phase) >= 0.0) 0.72 else -0.72
          "triangle" -> (2.0 / PI) * asin(sin(phase))
          else -> sin(phase)
        }
        val sample = (buf[i].toDouble() + raw * env * vol * 29000.0)
          .coerceIn(-32000.0, 32000.0)
        buf[i] = sample.toInt().toShort()
      }
    }

    when (soundId) {
      "bell" -> {
        addTone(880.0, 0.0, 0.34, "triangle", 0.9)
        addTone(1318.5, 0.22, 0.55, "sine", 0.85)
        addTone(880.0, 0.95, 0.34, "triangle", 0.9)
        addTone(1318.5, 1.17, 0.6, "sine", 0.85)
      }
      "digital" -> {
        for (at in doubleArrayOf(0.0, 0.17, 0.34, 0.72, 0.89, 1.06)) {
          addTone(1046.5, at, 0.11, "square", 0.62)
        }
      }
      "soft" -> {
        addTone(440.0, 0.0, 0.42, "sine", 0.78)
        addTone(554.37, 0.3, 0.58, "sine", 0.78)
      }
      else -> {
        // "chime"
        addTone(659.25, 0.0, 0.24, "sine", 0.88)
        addTone(830.61, 0.16, 0.24, "sine", 0.88)
        addTone(987.77, 0.32, 0.42, "sine", 0.88)
        addTone(659.25, 0.95, 0.24, "sine", 0.88)
        addTone(830.61, 1.11, 0.24, "sine", 0.88)
        addTone(987.77, 1.27, 0.5, "sine", 0.88)
      }
    }
    return buf
  }

  private fun ensureWavFile(context: Context, soundId: String): File {
    val file = File(context.cacheDir, "qt_alarm_${soundId}_v1.wav")
    if (file.exists() && file.length() > 44L) return file

    val pcm = synthesizeSoundPcm(soundId)
    val dataSize = pcm.size * 2
    val totalDataLen = dataSize + 36
    val sr = 16000
    val byteRate = sr * 2

    val header = ByteArray(44)
    fun putAscii(offset: Int, s: String) {
      for (i in s.indices) header[offset + i] = s[i].code.toByte()
    }
    fun putIntLE(offset: Int, v: Int) {
      header[offset] = (v and 0xff).toByte()
      header[offset + 1] = ((v shr 8) and 0xff).toByte()
      header[offset + 2] = ((v shr 16) and 0xff).toByte()
      header[offset + 3] = ((v shr 24) and 0xff).toByte()
    }
    fun putShortLE(offset: Int, v: Int) {
      header[offset] = (v and 0xff).toByte()
      header[offset + 1] = ((v shr 8) and 0xff).toByte()
    }

    putAscii(0, "RIFF")
    putIntLE(4, totalDataLen)
    putAscii(8, "WAVE")
    putAscii(12, "fmt ")
    putIntLE(16, 16)
    putShortLE(20, 1)
    putShortLE(22, 1)
    putIntLE(24, sr)
    putIntLE(28, byteRate)
    putShortLE(32, 2)
    putShortLE(34, 16)
    putAscii(36, "data")
    putIntLE(40, dataSize)

    val bytes = ByteArray(dataSize)
    for (i in pcm.indices) {
      val s = pcm[i].toInt()
      bytes[i * 2] = (s and 0xff).toByte()
      bytes[i * 2 + 1] = ((s shr 8) and 0xff).toByte()
    }

    FileOutputStream(file).use { fos ->
      fos.write(header)
      fos.write(bytes)
      fos.flush()
    }
    return file
  }

  private fun chooseAudioAttributes(context: Context): AudioAttributes {
    val usage = try {
      val am = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      val alarmVol = am.getStreamVolume(AudioManager.STREAM_ALARM)
      val mediaVol = am.getStreamVolume(AudioManager.STREAM_MUSIC)
      if (alarmVol > 0 || mediaVol == 0) {
        AudioAttributes.USAGE_ALARM
      } else {
        AudioAttributes.USAGE_MEDIA
      }
    } catch (_: Exception) {
      AudioAttributes.USAGE_ALARM
    }
    return AudioAttributes.Builder()
      .setUsage(usage)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
  }

  private fun requestTransientFocus(context: Context, attrs: AudioAttributes) {
    try {
      val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        activeFocusRequest?.let { am.abandonAudioFocusRequest(it) }
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
          .setAudioAttributes(attrs)
          .setWillPauseWhenDucked(false)
          .build()
        am.requestAudioFocus(req)
        activeFocusRequest = req
      } else {
        @Suppress("DEPRECATION")
        am.requestAudioFocus(null, AudioManager.STREAM_ALARM, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
      }
    } catch (_: Exception) {
    }
  }

  private fun abandonFocus(context: Context) {
    try {
      val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        activeFocusRequest?.let { am.abandonAudioFocusRequest(it) }
        activeFocusRequest = null
      }
    } catch (_: Exception) {
    }
  }

  fun startVibration(context: Context, repeat: Boolean) {
    try {
      val pattern = if (repeat) {
        longArrayOf(0, 400, 260, 400, 800)
      } else {
        longArrayOf(0, 350, 200, 350)
      }
      val repeatIdx = if (repeat) 0 else -1
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
        vm?.defaultVibrator?.vibrate(VibrationEffect.createWaveform(pattern, repeatIdx))
      } else {
        @Suppress("DEPRECATION")
        val v = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          v?.vibrate(VibrationEffect.createWaveform(pattern, repeatIdx))
        } else {
          @Suppress("DEPRECATION")
          v?.vibrate(pattern, repeatIdx)
        }
      }
    } catch (_: Exception) {
    }
  }

  fun stopVibration(context: Context) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
        vm?.defaultVibrator?.cancel()
      } else {
        @Suppress("DEPRECATION")
        val v = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        v?.cancel()
      }
    } catch (_: Exception) {
    }
  }

  /**
   * Synchronously starts MediaPlayer on the calling main thread (or posts if off-main).
   * Running synchronously inside ReminderPlaybackService / onReceive prevents Android from
   * suspending the process before playback even starts!
   */
  fun playAlertSound(
    context: Context,
    soundIdOverride: String? = null,
    loop: Boolean = false,
    maxDurationMs: Long = 5500L,
    withVibration: Boolean = true,
    onDone: (() -> Unit)? = null
  ) {
    val appCtx = context.applicationContext
    val soundId = soundIdOverride ?: getReminderSound(appCtx)

    val runPlay: () -> Unit = {
      if (withVibration) {
        startVibration(appCtx, repeat = loop)
      }
      if (soundId == "mute") {
        stopAlertSoundOnly(appCtx)
        onDone?.invoke()
      } else {
        val existing = activePlayer
        if (existing != null && existing.isPlaying && loop && !activeIsLooping && soundIdOverride == null) {
          try {
            existing.isLooping = true
            activeIsLooping = true
            val token = ++activePlayToken
            mainHandler.postDelayed({
              if (activePlayToken == token) {
                stopAllAlertEffects(appCtx)
                onDone?.invoke()
              }
            }, maxDurationMs)
          } catch (_: Exception) {
          }
        } else {
          stopAlertSoundOnly(appCtx)
          val token = ++activePlayToken
          activeIsLooping = loop

          try {
            val attrs = chooseAudioAttributes(appCtx)
            requestTransientFocus(appCtx, attrs)
            val mp = MediaPlayer()
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
              mp.setAudioAttributes(attrs)
            }
            if (soundId == "system") {
              val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
              if (uri == null) {
                mp.release()
                onDone?.invoke()
              } else {
                mp.setDataSource(appCtx, uri)
                mp.isLooping = loop
                mp.setOnCompletionListener { player ->
                  if (!loop) {
                    try { player.release() } catch (_: Exception) {}
                    if (activePlayer === player) activePlayer = null
                    abandonFocus(appCtx)
                    onDone?.invoke()
                  }
                }
                mp.prepare()
                mp.start()
                activePlayer = mp
              }
            } else {
              val wav = ensureWavFile(appCtx, soundId)
              mp.setDataSource(wav.absolutePath)
              mp.isLooping = loop
              mp.setOnCompletionListener { player ->
                if (!loop) {
                  try { player.release() } catch (_: Exception) {}
                  if (activePlayer === player) activePlayer = null
                  abandonFocus(appCtx)
                  onDone?.invoke()
                }
              }
              mp.prepare()
              mp.start()
              activePlayer = mp
            }

            mainHandler.postDelayed({
              if (activePlayToken == token) {
                stopAllAlertEffects(appCtx)
                onDone?.invoke()
              }
            }, maxDurationMs)
          } catch (_: Exception) {
            onDone?.invoke()
          }
        }
      }
    }

    if (Looper.myLooper() == Looper.getMainLooper()) {
      runPlay()
    } else {
      mainHandler.post(runPlay)
    }
  }

  private fun stopAlertSoundOnly(context: Context) {
    try {
      activePlayer?.let { mp ->
        try {
          if (mp.isPlaying) mp.stop()
        } catch (_: Exception) {
        }
        try {
          mp.release()
        } catch (_: Exception) {
        }
      }
      activePlayer = null
      activeIsLooping = false
      abandonFocus(context)
    } catch (_: Exception) {
    }
  }

  fun stopAllAlertEffects(context: Context) {
    val appCtx = context.applicationContext
    val runStop: () -> Unit = {
      activePlayToken++
      stopAlertSoundOnly(appCtx)
      stopVibration(appCtx)
    }
    if (Looper.myLooper() == Looper.getMainLooper()) {
      runStop()
    } else {
      mainHandler.post(runStop)
    }
  }

  fun previewSoundBriefly(context: Context, soundId: String) {
    playAlertSound(
      context = context,
      soundIdOverride = soundId,
      loop = false,
      maxDurationMs = 2800L,
      withVibration = false
    )
  }

  fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
      if (nm.getNotificationChannel(CHANNEL_ID) != null) return

      val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
      val audioAttrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ALARM)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()

      val channel = NotificationChannel(
        CHANNEL_ID,
        "待办与吃药强提醒",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "QuickTodo 定时与吃药提醒（支持响铃、震动与锁屏亮屏弹窗）"
        enableVibration(true)
        vibrationPattern = longArrayOf(0, 400, 220, 400)
        enableLights(true)
        setSound(soundUri, audioAttrs)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        setShowBadge(true)
      }
      nm.createNotificationChannel(channel)
    }
  }

  private fun stableId(rawId: String): Int = ReminderReconcileLogic.stableId(rawId)

  fun canonicalBaseNotifId(todoId: String, slot: String, fallbackNotifId: Int): Int {
    return ReminderReconcileLogic.canonicalBaseNotifId(todoId, slot, fallbackNotifId)
  }

  private fun buildReceiverPendingIntent(
    context: Context,
    notifId: Int,
    todoId: String,
    title: String,
    body: String,
    repeatRule: String,
    slot: String,
    dosage: String,
    triggerAtMs: Long
  ): PendingIntent {
    val intent = Intent(context, ReminderAlarmReceiver::class.java).apply {
      action = "com.quicktodo.app.ACTION_REMINDER_$notifId"
      putExtra(EXTRA_NOTIF_ID, notifId)
      putExtra(EXTRA_TODO_ID, todoId)
      putExtra(EXTRA_TITLE, title)
      putExtra(EXTRA_BODY, body)
      putExtra(EXTRA_REPEAT_RULE, repeatRule)
      putExtra(EXTRA_SLOT, slot)
      putExtra(EXTRA_DOSAGE, dosage)
      putExtra(EXTRA_TRIGGER_MS, triggerAtMs)
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    return PendingIntent.getBroadcast(context, notifId, intent, flags)
  }

  private fun buildShowAppPendingIntent(context: Context, notifId: Int): PendingIntent {
    val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?: Intent(context, MainActivity::class.java)
    launchIntent.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    return PendingIntent.getActivity(context, notifId, launchIntent, flags)
  }

  private fun buildStopSoundPendingIntent(context: Context, notifId: Int): PendingIntent {
    val intent = Intent(context, ReminderStopSoundReceiver::class.java).apply {
      action = "com.quicktodo.app.ACTION_STOP_SOUND_$notifId"
      putExtra(EXTRA_NOTIF_ID, notifId)
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    return PendingIntent.getBroadcast(context, notifId + 70000, intent, flags)
  }

  private fun buildMedCheckinPendingIntent(
    context: Context,
    notifId: Int,
    todoId: String,
    slot: String,
    dateKey: String
  ): PendingIntent {
    val intent = Intent(context, ReminderNotificationActionReceiver::class.java).apply {
      action = "$ACTION_MED_CHECKIN_PREFIX$notifId"
      putExtra(EXTRA_NOTIF_ID, notifId)
      putExtra(EXTRA_TODO_ID, todoId)
      putExtra(EXTRA_SLOT, slot)
      putExtra(EXTRA_DATE_KEY, dateKey)
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    return PendingIntent.getBroadcast(context, notifId + 120000, intent, flags)
  }

  private fun buildMedSnoozePendingIntent(
    context: Context,
    notifId: Int,
    todoId: String,
    title: String,
    body: String,
    slot: String,
    dosage: String
  ): PendingIntent {
    val intent = Intent(context, ReminderNotificationActionReceiver::class.java).apply {
      action = "$ACTION_MED_SNOOZE_PREFIX$notifId"
      putExtra(EXTRA_NOTIF_ID, notifId)
      putExtra(EXTRA_TODO_ID, todoId)
      putExtra(EXTRA_TITLE, title)
      putExtra(EXTRA_BODY, body)
      putExtra(EXTRA_SLOT, slot)
      putExtra(EXTRA_DOSAGE, dosage)
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    return PendingIntent.getBroadcast(context, notifId + 140000, intent, flags)
  }

  fun buildAlarmNotification(
    context: Context,
    notifId: Int,
    todoId: String,
    title: String,
    body: String,
    slot: String,
    dosage: String,
    silentChannel: Boolean
  ): Notification {
    ensureChannel(context)
    val alertIntent = Intent(context, ReminderAlertActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or
        Intent.FLAG_ACTIVITY_CLEAR_TOP or
        Intent.FLAG_ACTIVITY_SINGLE_TOP
      putExtra(EXTRA_NOTIF_ID, notifId)
      putExtra(EXTRA_TODO_ID, todoId)
      putExtra(EXTRA_TITLE, title)
      putExtra(EXTRA_BODY, body)
      putExtra(EXTRA_SLOT, slot)
      putExtra(EXTRA_DOSAGE, dosage)
    }
    val fullScreenPendingIntent = PendingIntent.getActivity(
      context,
      notifId + 50000,
      alertIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val openIntent = buildShowAppPendingIntent(context, notifId)
    val stopIntent = buildStopSoundPendingIntent(context, notifId)

    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.mipmap.ic_launcher)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .setContentIntent(openIntent)
      .setDeleteIntent(stopIntent)
      .setFullScreenIntent(fullScreenPendingIntent, true)
      .addExtras(
        Bundle().apply {
          putString(EXTRA_TODO_ID, todoId)
          putString(EXTRA_SLOT, slot)
        }
      )

    if (slot.isNotEmpty() && todoId.isNotEmpty()) {
      val dateKey = calendarToDateKey(Calendar.getInstance())
      val isMultiMed = todoId.contains(",")
      val checkinLabel = if (isMultiMed) "✓ 全部已服" else "✓ 已服打卡"
      builder.addAction(
        0,
        checkinLabel,
        buildMedCheckinPendingIntent(context, notifId, todoId, slot, dateKey)
      )
      builder.addAction(
        0,
        "10 分钟后再提醒",
        buildMedSnoozePendingIntent(context, notifId, todoId, title, body, slot, dosage)
      )
    }

    if (silentChannel) {
      builder.setSilent(true)
    }
    return builder.build()
  }

  @SuppressLint("MissingPermission")
  fun scheduleSingleAlarm(
    context: Context,
    notifId: Int,
    todoId: String,
    title: String,
    body: String,
    repeatRule: String,
    slot: String,
    dosage: String,
    triggerAtMs: Long
  ): String {
    ensureChannel(context)
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val operation = buildReceiverPendingIntent(
      context,
      notifId,
      todoId,
      title,
      body,
      repeatRule,
      slot,
      dosage,
      triggerAtMs
    )
    val showIntent = buildShowAppPendingIntent(context, notifId)

    return try {
      val canExact = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        alarmManager.canScheduleExactAlarms()
      } else {
        true
      }

      if (canExact) {
        val info = AlarmManager.AlarmClockInfo(triggerAtMs, showIntent)
        alarmManager.setAlarmClock(info, operation)
        "alarmClock"
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, operation)
        "allowWhileIdle"
      } else {
        alarmManager.set(AlarmManager.RTC_WAKEUP, triggerAtMs, operation)
        "standard"
      }
    } catch (_: SecurityException) {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, operation)
      } else {
        alarmManager.set(AlarmManager.RTC_WAKEUP, triggerAtMs, operation)
      }
      "fallback"
    }
  }

  private fun cancelSingleAlarm(context: Context, notifId: Int) {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    val intent = Intent(context, ReminderAlarmReceiver::class.java).apply {
      action = "com.quicktodo.app.ACTION_REMINDER_$notifId"
    }
    val flags = PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
    val existing = PendingIntent.getBroadcast(context, notifId, intent, flags)
    if (existing != null) {
      alarmManager.cancel(existing)
      existing.cancel()
    }
  }

  fun dismissNotificationAndSnooze(context: Context, notifId: Int) {
    if (notifId <= 0) return
    val snoozeId = notifId + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET
    cancelSingleAlarm(context, snoozeId)
    if (activeForegroundNotifId == notifId || activeForegroundNotifId == snoozeId) {
      removeForegroundOnDestroy = true
      stopAllAlertEffects(context)
      try {
        context.stopService(Intent(context, ReminderPlaybackService::class.java))
      } catch (_: Exception) {
      }
    }
    try {
      val nmc = NotificationManagerCompat.from(context)
      nmc.cancel(notifId)
      nmc.cancel(snoozeId)
    } catch (_: Exception) {
    }
    ReminderAlertActivity.dismissIfMatching(notifId = notifId, snoozeId = snoozeId)
  }

  private fun dismissSpecificNotification(
    context: Context,
    rawNotifId: Int,
    todoId: String,
    slot: String
  ) {
    val baseId = canonicalBaseNotifId(todoId, slot, rawNotifId)
    val snoozeId = if (baseId > 0) baseId + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET else -1
    if (baseId > 0) {
      dismissNotificationAndSnooze(context, baseId)
    }
    if (rawNotifId > 0 && rawNotifId != baseId && rawNotifId != snoozeId) {
      cancelSingleAlarm(context, rawNotifId)
      if (activeForegroundNotifId == rawNotifId) {
        removeForegroundOnDestroy = true
        stopAllAlertEffects(context)
        try {
          context.stopService(Intent(context, ReminderPlaybackService::class.java))
        } catch (_: Exception) {
        }
      }
      try {
        NotificationManagerCompat.from(context).cancel(rawNotifId)
      } catch (_: Exception) {
      }
    }
    ReminderAlertActivity.dismissIfMatching(
      notifId = rawNotifId,
      snoozeId = snoozeId,
      todoId = todoId,
      slot = slot
    )
  }

  fun dismissActiveNotificationsBySlot(context: Context, slot: String) {
    if (slot.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
    try {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      for (sbn in nm.activeNotifications) {
        val sbnSlot = sbn.notification?.extras?.getString(EXTRA_SLOT) ?: ""
        if (sbnSlot == slot) {
          val sbnTodoId = sbn.notification?.extras?.getString(EXTRA_TODO_ID) ?: ""
          dismissSpecificNotification(context, sbn.id, sbnTodoId, sbnSlot)
        }
      }
    } catch (_: Exception) {
    }
  }

  private fun dismissActiveNotificationsByTodoId(context: Context, todoId: String) {
    if (todoId.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
    try {
      val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      for (sbn in nm.activeNotifications) {
        val sbnTodoId = sbn.notification?.extras?.getString(EXTRA_TODO_ID) ?: ""
        if (sbnTodoId == todoId) {
          val sbnSlot = sbn.notification?.extras?.getString(EXTRA_SLOT) ?: ""
          dismissSpecificNotification(context, sbn.id, sbnTodoId, sbnSlot)
        }
      }
    } catch (_: Exception) {
    }
  }

  fun recordFiredNotification(context: Context, notifId: Int, todoId: String, slot: String) {
    val cleanTodoId = todoId.trim()
    val cleanSlot = slot.trim()
    if (ReminderReconcileLogic.isTestNotification(notifId, cleanTodoId)) return
    val baseId = canonicalBaseNotifId(cleanTodoId, cleanSlot, notifId)
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_FIRED_NOTIFS_JSON, "[]") ?: "[]"
    val next = JSONArray()
    try {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        val existingNotifId = obj.optInt("notifId", -1)
        val existingBaseId = obj.optInt("baseNotifId", -1)
        if (existingNotifId == notifId && existingBaseId == baseId) continue
        if (baseId > 0 && existingBaseId == baseId) continue
        next.put(obj)
      }
    } catch (_: Exception) {
    }
    next.put(
      JSONObject().apply {
        put("notifId", notifId)
        put("baseNotifId", baseId)
        put("id", cleanTodoId)
        put("slot", cleanSlot)
      }
    )
    val capped = if (next.length() > 100) {
      JSONArray().also { trimmed ->
        for (i in (next.length() - 100) until next.length()) {
          trimmed.put(next.getJSONObject(i))
        }
      }
    } else {
      next
    }
    prefs.edit().putString(KEY_FIRED_NOTIFS_JSON, capped.toString()).apply()
  }

  fun clearFiredNotification(
    context: Context,
    notifId: Int,
    todoId: String = "",
    slot: String = ""
  ) {
    val cleanTodoId = todoId.trim()
    val cleanSlot = slot.trim()
    val targetBaseId = if (cleanTodoId.isNotEmpty() || cleanSlot.isNotEmpty()) {
      canonicalBaseNotifId(cleanTodoId, cleanSlot, notifId)
    } else {
      notifId
    }
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_FIRED_NOTIFS_JSON, "[]") ?: "[]"
    if (raw == "[]") return
    val kept = JSONArray()
    var changed = false
    try {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        val entryNotifId = obj.optInt("notifId", -1)
        val entryBaseId = obj.optInt("baseNotifId", -1)
        val entryTodoId = obj.optString("id", "").trim()
        val entrySlot = obj.optString("slot", "").trim()
        val matches =
          (notifId > 0 && (entryNotifId == notifId || entryBaseId == notifId)) ||
            (targetBaseId > 0 && (entryNotifId == targetBaseId || entryBaseId == targetBaseId)) ||
            (cleanSlot.isNotEmpty() && entrySlot == cleanSlot) ||
            (cleanSlot.isEmpty() && cleanTodoId.isNotEmpty() && entrySlot.isEmpty() && entryTodoId == cleanTodoId)
        if (matches) {
          changed = true
        } else {
          kept.put(obj)
        }
      }
    } catch (_: Exception) {
      return
    }
    if (changed) {
      prefs.edit().putString(KEY_FIRED_NOTIFS_JSON, kept.toString()).apply()
    }
  }

  fun scheduleSnoozeAlarm(
    context: Context,
    origNotifId: Int,
    todoId: String,
    title: String,
    body: String,
    slot: String,
    dosage: String,
    delayMs: Long = 10 * 60 * 1000L
  ): Int {
    val appCtx = context.applicationContext
    val baseId = canonicalBaseNotifId(todoId, slot, origNotifId)
    val snoozeId = if (baseId > 0) baseId + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET else 199999
    if (baseId > 0) {
      dismissNotificationAndSnooze(appCtx, baseId)
    }
    if (origNotifId > 0 && origNotifId != baseId && origNotifId != snoozeId) {
      cancelSingleAlarm(appCtx, origNotifId)
      try {
        NotificationManagerCompat.from(appCtx).cancel(origNotifId)
      } catch (_: Exception) {
      }
    }
    clearFiredNotification(appCtx, origNotifId, todoId, slot)
    val nextMs = System.currentTimeMillis() + delayMs
    scheduleSingleAlarm(
      appCtx,
      snoozeId,
      todoId,
      title,
      body,
      "",
      slot,
      dosage,
      nextMs
    )
    if (!ReminderReconcileLogic.isTestNotification(baseId, todoId)) {
      val prefs = appCtx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      val raw = prefs.getString(KEY_SNOOZED_ALARMS_JSON, "[]") ?: "[]"
      val kept = JSONArray()
      try {
        val arr = JSONArray(raw)
        for (i in 0 until arr.length()) {
          val obj = arr.optJSONObject(i) ?: continue
          val existingNotifId = obj.optInt("notifId", -1)
          val existingBaseId = obj.optInt("baseNotifId", -1)
          if (existingNotifId != snoozeId && (baseId <= 0 || existingBaseId != baseId)) {
            kept.put(obj)
          }
        }
      } catch (_: Exception) {
      }
      kept.put(
        JSONObject().apply {
          put("notifId", snoozeId)
          put("baseNotifId", baseId)
          put("id", todoId.trim())
          put("slot", slot.trim())
          put("triggerAtMs", nextMs)
        }
      )
      prefs.edit().putString(KEY_SNOOZED_ALARMS_JSON, kept.toString()).apply()
    }
    return snoozeId
  }

  private fun parseEveryNDays(rule: String): Int? {
    val clean = rule.trim().lowercase(Locale.US)
    if (!clean.startsWith("every:")) return null
    val n = clean.removePrefix("every:").trim().toIntOrNull() ?: return null
    return if (n in 2..365) n else null
  }

  private fun civilToEpochDay(year: Int, month: Int, day: Int): Long {
    val y = if (month <= 2) year - 1 else year
    val era = (if (y >= 0) y else y - 399) / 400
    val yoe = y - era * 400
    val doy = (153 * (month + (if (month > 2) -3 else 9)) + 2) / 5 + day - 1
    val doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
    return era * 146097L + doe - 719468L
  }

  private fun parseDateKeyParts(dateKey: String): Triple<Int, Int, Int>? {
    val parts = dateKey.trim().split("-")
    if (parts.size != 3) return null
    val y = parts[0].toIntOrNull() ?: return null
    val m = parts[1].toIntOrNull() ?: return null
    val d = parts[2].toIntOrNull() ?: return null
    if (m !in 1..12 || d !in 1..31) return null
    return Triple(y, m, d)
  }

  private fun calendarToDateKey(cal: Calendar): String {
    val y = cal.get(Calendar.YEAR)
    val m = cal.get(Calendar.MONTH) + 1
    val d = cal.get(Calendar.DAY_OF_MONTH)
    return String.format(Locale.US, "%04d-%02d-%02d", y, m, d)
  }

  private fun dateKeyToCalendar(dateKey: String): Calendar? {
    val (y, m, d) = parseDateKeyParts(dateKey) ?: return null
    return Calendar.getInstance().apply {
      set(Calendar.YEAR, y)
      set(Calendar.MONTH, m - 1)
      set(Calendar.DAY_OF_MONTH, d)
      set(Calendar.HOUR_OF_DAY, 0)
      set(Calendar.MINUTE, 0)
      set(Calendar.SECOND, 0)
      set(Calendar.MILLISECOND, 0)
    }
  }

  private data class MedPlanRecord(
    val id: String,
    val name: String,
    val dosage: String,
    val note: String,
    val repeatRule: String,
    val startDate: String,
    val createdDate: String,
    val dailyTimes: List<String>,
    val checkedTodaySlots: Set<String>
  )

  private fun parseMedPlansArray(arr: JSONArray): List<MedPlanRecord> {
    val out = ArrayList<MedPlanRecord>()
    for (i in 0 until arr.length()) {
      val obj = arr.optJSONObject(i) ?: continue
      val id = obj.optString("id", "").trim()
      val name = obj.optString("name", "").trim()
      if (id.isEmpty() || name.isEmpty()) continue
      val times = ArrayList<String>()
      val timesArr = obj.optJSONArray("dailyTimes")
      if (timesArr != null) {
        for (j in 0 until timesArr.length()) {
          val s = timesArr.optString(j, "").trim()
          if (s.isNotEmpty()) times.add(s)
        }
      }
      if (times.isEmpty()) continue
      val checked = HashSet<String>()
      val checkedArr = obj.optJSONArray("checkedTodaySlots")
      if (checkedArr != null) {
        for (j in 0 until checkedArr.length()) {
          val s = checkedArr.optString(j, "").trim()
          if (s.isNotEmpty()) checked.add(s)
        }
      }
      out.add(
        MedPlanRecord(
          id = id,
          name = name,
          dosage = obj.optString("dosage", "").trim(),
          note = obj.optString("note", "").trim(),
          repeatRule = obj.optString("repeatRule", "daily").trim().ifEmpty { "daily" },
          startDate = obj.optString("startDate", "").trim(),
          createdDate = obj.optString("createdDate", "").trim(),
          dailyTimes = times,
          checkedTodaySlots = checked
        )
      )
    }
    return out
  }

  private fun medPlanOccursOnCal(plan: MedPlanRecord, targetCal: Calendar): Boolean {
    val ty = targetCal.get(Calendar.YEAR)
    val tm = targetCal.get(Calendar.MONTH) + 1
    val td = targetCal.get(Calendar.DAY_OF_MONTH)
    val targetEpoch = civilToEpochDay(ty, tm, td)

    val createdParts = parseDateKeyParts(plan.createdDate)
    val startParts = parseDateKeyParts(plan.startDate)
    val createdEpoch = createdParts?.let { civilToEpochDay(it.first, it.second, it.third) }
    val startEpoch = startParts?.let { civilToEpochDay(it.first, it.second, it.third) }
    val anchorParts = startParts ?: createdParts
    val anchorEpoch = startEpoch ?: createdEpoch

    val floorEpoch = when {
      createdEpoch != null && startEpoch != null -> maxOf(createdEpoch, startEpoch)
      createdEpoch != null -> createdEpoch
      startEpoch != null -> startEpoch
      else -> null
    }
    if (floorEpoch != null && targetEpoch < floorEpoch) {
      return false
    }

    val rule = plan.repeatRule.lowercase(Locale.US)
    val everyN = parseEveryNDays(rule)
    if (everyN != null) {
      if (anchorEpoch == null) return true
      val diff = targetEpoch - anchorEpoch
      return diff >= 0L && diff % everyN.toLong() == 0L
    }

    return when (rule) {
      "daily" -> true
      "weekdays" -> {
        val dow = targetCal.get(Calendar.DAY_OF_WEEK)
        dow != Calendar.SATURDAY && dow != Calendar.SUNDAY
      }
      "weekly" -> {
        val anchorCal = if (plan.startDate.isNotEmpty()) {
          dateKeyToCalendar(plan.startDate)
        } else if (plan.createdDate.isNotEmpty()) {
          dateKeyToCalendar(plan.createdDate)
        } else {
          null
        }
        anchorCal == null || targetCal.get(Calendar.DAY_OF_WEEK) == anchorCal.get(Calendar.DAY_OF_WEEK)
      }
      "monthly" -> {
        if (anchorParts == null) {
          true
        } else {
          val maxDay = targetCal.getActualMaximum(Calendar.DAY_OF_MONTH)
          td == minOf(anchorParts.third, maxDay)
        }
      }
      else -> true
    }
  }

  private data class MergedMedSlotAlarm(
    val notifId: Int,
    val todoIdCsv: String,
    val title: String,
    val body: String,
    val slot: String,
    val triggerAtMs: Long
  )

  private fun computeNextMergedMedSlotAlarm(
    plans: List<MedPlanRecord>,
    slotHHMM: String,
    nowMs: Long,
    todayDateKey: String,
    skipDateKey: String?,
    respectCheckedToday: Boolean
  ): MergedMedSlotAlarm? {
    val parts = slotHHMM.split(":")
    if (parts.size != 2) return null
    val hh = parts[0].toIntOrNull() ?: return null
    val mm = parts[1].toIntOrNull() ?: return null

    val baseCal = Calendar.getInstance().apply { timeInMillis = nowMs }
    val slotPlans = plans.filter { it.dailyTimes.contains(slotHHMM) }
    if (slotPlans.isEmpty()) return null

    for (dayOffset in 0 until 400) {
      val cand = (baseCal.clone() as Calendar).apply {
        add(Calendar.DAY_OF_YEAR, dayOffset)
        set(Calendar.HOUR_OF_DAY, hh)
        set(Calendar.MINUTE, mm)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
      }
      if (cand.timeInMillis <= nowMs + 1000L) continue
      val candKey = calendarToDateKey(cand)
      if (skipDateKey != null && candKey == skipDateKey) continue

      val matched = slotPlans.filter { plan ->
        if (!medPlanOccursOnCal(plan, cand)) return@filter false
        if (respectCheckedToday && candKey == todayDateKey && plan.checkedTodaySlots.contains(slotHHMM)) {
          return@filter false
        }
        true
      }
      if (matched.isEmpty()) continue

      val title = if (matched.size > 1) {
        "💊 $slotHHMM 该吃药啦（共 ${matched.size} 种）"
      } else {
        "💊 $slotHHMM 该吃药啦"
      }
      val body = matched.joinToString("\n") { m ->
        val sb = StringBuilder("• ${m.name}")
        if (m.dosage.isNotEmpty()) sb.append(" · ${m.dosage}")
        if (m.note.isNotEmpty()) sb.append("（${m.note}）")
        sb.toString()
      }
      return MergedMedSlotAlarm(
        notifId = stableId("med_slot#$slotHHMM"),
        todoIdCsv = matched.joinToString(",") { it.id },
        title = title,
        body = body,
        slot = slotHHMM,
        triggerAtMs = cand.timeInMillis
      )
    }
    return null
  }

  fun computeNextRepeatMs(baseMs: Long, repeatRule: String): Long? {
    if (repeatRule.isEmpty()) return null
    val now = System.currentTimeMillis()
    val cal = Calendar.getInstance().apply {
      timeInMillis = if (baseMs > 0L) baseMs else now
    }
    val everyN = parseEveryNDays(repeatRule)
    for (step in 0 until 400) {
      if (everyN != null) {
        cal.add(Calendar.DAY_OF_YEAR, everyN)
      } else {
        when (repeatRule) {
          "daily" -> cal.add(Calendar.DAY_OF_YEAR, 1)
          "weekdays" -> {
            cal.add(Calendar.DAY_OF_YEAR, 1)
            while (
              cal.get(Calendar.DAY_OF_WEEK) == Calendar.SATURDAY ||
              cal.get(Calendar.DAY_OF_WEEK) == Calendar.SUNDAY
            ) {
              cal.add(Calendar.DAY_OF_YEAR, 1)
            }
          }
          "weekly" -> cal.add(Calendar.DAY_OF_YEAR, 7)
          "monthly" -> cal.add(Calendar.MONTH, 1)
          else -> return null
        }
      }
      if (cal.timeInMillis > now + 1000L) {
        return cal.timeInMillis
      }
    }
    return null
  }

  private fun computeNextSlotTriggerMs(
    slotHHMM: String,
    repeatRule: String,
    anchorMs: Long,
    skipToday: Boolean
  ): Long? {
    val parts = slotHHMM.split(":")
    if (parts.size != 2) return null
    val hh = parts[0].toIntOrNull() ?: return null
    val mm = parts[1].toIntOrNull() ?: return null

    val now = System.currentTimeMillis()
    val todayCal = Calendar.getInstance()
    val anchorCal = if (anchorMs > 0L) {
      Calendar.getInstance().apply { timeInMillis = anchorMs }
    } else {
      null
    }
    val anchorEpoch = anchorCal?.let {
      civilToEpochDay(
        it.get(Calendar.YEAR),
        it.get(Calendar.MONTH) + 1,
        it.get(Calendar.DAY_OF_MONTH)
      )
    }

    val rule = if (repeatRule.isEmpty()) "daily" else repeatRule
    val everyN = parseEveryNDays(rule)
    val startOffset = if (skipToday) 1 else 0

    for (dayOffset in startOffset until 400) {
      val cand = (todayCal.clone() as Calendar).apply {
        add(Calendar.DAY_OF_YEAR, dayOffset)
        set(Calendar.HOUR_OF_DAY, hh)
        set(Calendar.MINUTE, mm)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
      }
      if (cand.timeInMillis <= now + 1000L) continue

      val matches = if (everyN != null) {
        if (anchorEpoch == null) {
          true
        } else {
          val candEpoch = civilToEpochDay(
            cand.get(Calendar.YEAR),
            cand.get(Calendar.MONTH) + 1,
            cand.get(Calendar.DAY_OF_MONTH)
          )
          val diff = candEpoch - anchorEpoch
          diff >= 0L && diff % everyN.toLong() == 0L
        }
      } else {
        when (rule) {
          "daily" -> true
          "weekdays" -> {
            val dow = cand.get(Calendar.DAY_OF_WEEK)
            dow != Calendar.SATURDAY && dow != Calendar.SUNDAY
          }
          "weekly" -> anchorCal == null || cand.get(Calendar.DAY_OF_WEEK) == anchorCal.get(Calendar.DAY_OF_WEEK)
          "monthly" -> anchorCal == null || cand.get(Calendar.DAY_OF_MONTH) == minOf(
            anchorCal.get(Calendar.DAY_OF_MONTH),
            cand.getActualMaximum(Calendar.DAY_OF_MONTH)
          )
          else -> true
        }
      }
      if (matches) return cand.timeInMillis
    }
    return null
  }

  fun syncAllFromJson(context: Context, itemsJson: String): Int {
    val arr = try {
      JSONArray(itemsJson)
    } catch (_: Exception) {
      return 0
    }
    ensureChannel(context)
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    val oldJson = prefs.getString(KEY_ALARMS_JSON, "[]") ?: "[]"
    val oldNotifEntries = HashMap<Int, JSONObject>()
    try {
      val oldArr = JSONArray(oldJson)
      for (i in 0 until oldArr.length()) {
        val obj = oldArr.optJSONObject(i) ?: continue
        val oldId = obj.optInt("notifId", -1)
        if (oldId > 0) {
          cancelSingleAlarm(context, oldId)
          oldNotifEntries[oldId] = obj
        }
      }
    } catch (_: Exception) {
    }

    val now = System.currentTimeMillis()
    val todayCal = Calendar.getInstance().apply { timeInMillis = now }
    val todayKey = calendarToDateKey(todayCal)
    val saved = JSONArray()
    val savedMedPlans = JSONArray()
    val stillPendingNotifIds = HashSet<Int>()
    val stillPendingTodoIds = HashSet<String>()
    val stillPendingMedSlots = HashSet<String>()
    var count = 0

    try {
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        if (obj.optString("kind", "") == "med_plan") {
          savedMedPlans.put(obj)
          continue
        }

        val id = obj.optString("id", "")
        val todoIdCsv = obj.optString("todoIdCsv", "").trim()
        val checkinTargetId = if (todoIdCsv.isNotEmpty()) todoIdCsv else id
        val title = obj.optString("title", "").trim()
        val customBody = obj.optString("body", "").trim()
        val note = obj.optString("note", "").trim()
        val dosage = obj.optString("dosage", "").trim()
        val repeatRule = obj.optString("repeatRule", "").trim()
        val anchorMs = obj.optLong("triggerAtMs", 0L)
        val dailyTimes = obj.optJSONArray("dailyTimes")
        if (id.isEmpty() || title.isEmpty()) continue

        val head = if (dosage.isEmpty()) title else "$title · $dosage"

        if (dailyTimes != null && dailyTimes.length() > 0) {
          val checkedToday = HashSet<String>()
          val checkedArr = obj.optJSONArray("checkedTodaySlots")
          if (checkedArr != null) {
            for (k in 0 until checkedArr.length()) {
              checkedToday.add(checkedArr.optString(k, ""))
            }
          }
          val effRule = if (repeatRule.isEmpty()) "daily" else repeatRule

          for (j in 0 until dailyTimes.length()) {
            val slot = dailyTimes.optString(j, "").trim()
            if (slot.isEmpty()) continue
            val notifId = stableId("$id#$slot")
            val isCheckedToday = checkedToday.contains(slot)
            if (isCheckedToday) {
              dismissNotificationAndSnooze(context, notifId)
              dismissActiveNotificationsBySlot(context, slot)
            } else {
              stillPendingNotifIds.add(notifId)
              stillPendingMedSlots.add(slot)
            }

            val nextMs = computeNextSlotTriggerMs(
              slot,
              effRule,
              anchorMs,
              skipToday = isCheckedToday
            ) ?: continue

            val notifTitle = if (customBody.isNotEmpty()) title else "💊 QuickTodo 吃药提醒"
            val body = if (customBody.isNotEmpty()) {
              customBody
            } else if (note.isEmpty()) {
              "$head（$slot）"
            } else {
              "$head（$slot）\n$note"
            }
            scheduleSingleAlarm(
              context,
              notifId,
              checkinTargetId,
              notifTitle,
              body,
              effRule,
              slot,
              dosage,
              nextMs
            )

            saved.put(
              JSONObject().apply {
                put("notifId", notifId)
                put("id", checkinTargetId)
                put("title", notifTitle)
                put("body", body)
                put("repeatRule", effRule)
                put("slot", slot)
                put("dosage", dosage)
                put("triggerAtMs", nextMs)
              }
            )
            count++
          }
        } else {
          val notifId = stableId(id)
          var triggerAtMs = anchorMs
          if (triggerAtMs <= 0L) continue
          if (triggerAtMs > now + 30_000L) {
            dismissNotificationAndSnooze(context, notifId)
            dismissActiveNotificationsByTodoId(context, id)
          } else {
            stillPendingNotifIds.add(notifId)
            stillPendingTodoIds.add(id)
          }
          if (triggerAtMs <= now) {
            if (repeatRule.isNotEmpty()) {
              triggerAtMs = computeNextRepeatMs(triggerAtMs, repeatRule) ?: continue
            } else {
              continue
            }
          }

          val body = if (note.isEmpty()) head else "$head\n$note"
          scheduleSingleAlarm(
            context,
            notifId,
            id,
            "⏰ QuickTodo 提醒",
            body,
            repeatRule,
            "",
            dosage,
            triggerAtMs
          )

          saved.put(
            JSONObject().apply {
              put("notifId", notifId)
              put("id", id)
              put("title", "⏰ QuickTodo 提醒")
              put("body", body)
              put("repeatRule", repeatRule)
              put("slot", "")
              put("dosage", dosage)
              put("triggerAtMs", triggerAtMs)
            }
          )
          count++
        }
      }

      // Schedule cross-rule merged medication slot alarms
      val medPlans = parseMedPlansArray(savedMedPlans)
      val distinctSlots = LinkedHashSet<String>()
      for (plan in medPlans) {
        distinctSlots.addAll(plan.dailyTimes)
      }
      for (slot in distinctSlots) {
        val notifId = stableId("med_slot#$slot")
        val dueToday = medPlans.filter { it.dailyTimes.contains(slot) && medPlanOccursOnCal(it, todayCal) }
        val uncheckedToday = dueToday.filter { !it.checkedTodaySlots.contains(slot) }
        val allDueCheckedToday = dueToday.isNotEmpty() && uncheckedToday.isEmpty()

        if (allDueCheckedToday) {
          dismissNotificationAndSnooze(context, notifId)
          dismissActiveNotificationsBySlot(context, slot)
        } else if (uncheckedToday.isNotEmpty()) {
          stillPendingNotifIds.add(notifId)
          stillPendingMedSlots.add(slot)
        }

        val merged = computeNextMergedMedSlotAlarm(
          plans = medPlans,
          slotHHMM = slot,
          nowMs = now,
          todayDateKey = todayKey,
          skipDateKey = if (allDueCheckedToday) todayKey else null,
          respectCheckedToday = true
        ) ?: continue

        scheduleSingleAlarm(
          context,
          merged.notifId,
          merged.todoIdCsv,
          merged.title,
          merged.body,
          REPEAT_RULE_MED_SLOT,
          merged.slot,
          "",
          merged.triggerAtMs
        )

        saved.put(
          JSONObject().apply {
            put("notifId", merged.notifId)
            put("id", merged.todoIdCsv)
            put("title", merged.title)
            put("body", merged.body)
            put("repeatRule", REPEAT_RULE_MED_SLOT)
            put("slot", merged.slot)
            put("dosage", "")
            put("triggerAtMs", merged.triggerAtMs)
          }
        )
        count++
      }
    } catch (_: Exception) {
    }

    // Layer 1: authoritative scan of live notification shade entries
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      try {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        if (nm != null) {
          for (sbn in nm.activeNotifications) {
            val sbnTodoId = sbn.notification?.extras?.getString(EXTRA_TODO_ID)?.trim() ?: ""
            val sbnSlot = sbn.notification?.extras?.getString(EXTRA_SLOT)?.trim() ?: ""
            if (
              !ReminderReconcileLogic.shouldKeepNotification(
                sbn.id,
                sbnTodoId,
                sbnSlot,
                stillPendingNotifIds,
                stillPendingTodoIds,
                stillPendingMedSlots
              )
            ) {
              dismissSpecificNotification(context, sbn.id, sbnTodoId, sbnSlot)
            }
          }
        }
      } catch (_: Exception) {
      }
    }

    // Layer 2a: dismiss notifications for previously scheduled reminders now completed, disabled, or deleted
    for ((oldId, oldObj) in oldNotifEntries) {
      val oldTodoId = oldObj.optString("id", "").trim()
      val oldSlot = oldObj.optString("slot", "").trim()
      if (
        !stillPendingNotifIds.contains(oldId) &&
        !ReminderReconcileLogic.shouldKeepNotification(
          oldId,
          oldTodoId,
          oldSlot,
          stillPendingNotifIds,
          stillPendingTodoIds,
          stillPendingMedSlots
        )
      ) {
        dismissSpecificNotification(context, oldId, oldTodoId, oldSlot)
        if (oldSlot.isNotEmpty() && oldObj.optString("repeatRule", "") == REPEAT_RULE_MED_SLOT) {
          dismissActiveNotificationsBySlot(context, oldSlot)
        } else if (oldSlot.isEmpty() && oldTodoId.isNotEmpty()) {
          dismissActiveNotificationsByTodoId(context, oldTodoId)
        }
      }
    }

    // Layer 2b: reconcile tracked fired notifications (covers expired one-shot todos dropped from KEY_ALARMS_JSON)
    val keptFired = JSONArray()
    val rawFired = prefs.getString(KEY_FIRED_NOTIFS_JSON, "[]") ?: "[]"
    try {
      val firedArr = JSONArray(rawFired)
      for (i in 0 until firedArr.length()) {
        val obj = firedArr.optJSONObject(i) ?: continue
        val entryNotifId = obj.optInt("notifId", -1)
        val entryTodoId = obj.optString("id", "").trim()
        val entrySlot = obj.optString("slot", "").trim()
        if (
          ReminderReconcileLogic.shouldKeepNotification(
            entryNotifId,
            entryTodoId,
            entrySlot,
            stillPendingNotifIds,
            stillPendingTodoIds,
            stillPendingMedSlots
          )
        ) {
          keptFired.put(obj)
        } else {
          dismissSpecificNotification(context, entryNotifId, entryTodoId, entrySlot)
          if (entrySlot.isNotEmpty()) {
            dismissActiveNotificationsBySlot(context, entrySlot)
          } else if (entryTodoId.isNotEmpty()) {
            dismissActiveNotificationsByTodoId(context, entryTodoId)
          }
        }
      }
    } catch (_: Exception) {
    }

    // Layer 2c: reconcile tracked snooze alarms so completed/deleted items won't re-ring after snooze
    val keptSnoozes = JSONArray()
    val rawSnoozes = prefs.getString(KEY_SNOOZED_ALARMS_JSON, "[]") ?: "[]"
    try {
      val snoozeArr = JSONArray(rawSnoozes)
      for (i in 0 until snoozeArr.length()) {
        val obj = snoozeArr.optJSONObject(i) ?: continue
        val entryNotifId = obj.optInt("notifId", -1)
        val entryTodoId = obj.optString("id", "").trim()
        val entrySlot = obj.optString("slot", "").trim()
        val triggerAtMs = obj.optLong("triggerAtMs", 0L)
        if (
          !ReminderReconcileLogic.shouldKeepNotification(
            entryNotifId,
            entryTodoId,
            entrySlot,
            stillPendingNotifIds,
            stillPendingTodoIds,
            stillPendingMedSlots
          )
        ) {
          if (entryNotifId > 0) {
            cancelSingleAlarm(context, entryNotifId)
          }
          dismissSpecificNotification(context, entryNotifId, entryTodoId, entrySlot)
        } else if (triggerAtMs > now) {
          keptSnoozes.put(obj)
        }
      }
    } catch (_: Exception) {
    }

    prefs.edit()
      .putString(KEY_ALARMS_JSON, saved.toString())
      .putString(KEY_MED_PLANS_JSON, savedMedPlans.toString())
      .putString(KEY_MED_PLANS_DATE, todayKey)
      .putString(KEY_FIRED_NOTIFS_JSON, keptFired.toString())
      .putString(KEY_SNOOZED_ALARMS_JSON, keptSnoozes.toString())
      .apply()
    return count
  }

  fun rescheduleMedSlotAfterFire(context: Context, slot: String, firedTriggerMs: Long) {
    if (slot.isEmpty()) return
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val rawPlans = prefs.getString(KEY_MED_PLANS_JSON, "[]") ?: "[]"
    try {
      val plans = parseMedPlansArray(JSONArray(rawPlans))
      if (plans.isEmpty()) return
      val firedCal = Calendar.getInstance().apply { timeInMillis = firedTriggerMs }
      val firedDateKey = calendarToDateKey(firedCal)
      val refNow = maxOf(System.currentTimeMillis(), firedTriggerMs)
      val todayKey = calendarToDateKey(Calendar.getInstance().apply { timeInMillis = refNow })

      val next = computeNextMergedMedSlotAlarm(
        plans = plans,
        slotHHMM = slot,
        nowMs = refNow,
        todayDateKey = todayKey,
        skipDateKey = firedDateKey,
        respectCheckedToday = false
      ) ?: return

      scheduleSingleAlarm(
        context,
        next.notifId,
        next.todoIdCsv,
        next.title,
        next.body,
        REPEAT_RULE_MED_SLOT,
        next.slot,
        "",
        next.triggerAtMs
      )

      val rawAlarms = prefs.getString(KEY_ALARMS_JSON, "[]") ?: "[]"
      val arr = JSONArray(rawAlarms)
      var updated = false
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        if (obj.optInt("notifId", -1) == next.notifId) {
          obj.put("id", next.todoIdCsv)
          obj.put("title", next.title)
          obj.put("body", next.body)
          obj.put("triggerAtMs", next.triggerAtMs)
          updated = true
          break
        }
      }
      if (!updated) {
        arr.put(
          JSONObject().apply {
            put("notifId", next.notifId)
            put("id", next.todoIdCsv)
            put("title", next.title)
            put("body", next.body)
            put("repeatRule", REPEAT_RULE_MED_SLOT)
            put("slot", next.slot)
            put("dosage", "")
            put("triggerAtMs", next.triggerAtMs)
          }
        )
      }
      prefs.edit().putString(KEY_ALARMS_JSON, arr.toString()).apply()
    } catch (_: Exception) {
    }
  }

  fun updateSavedAlarmTime(context: Context, notifId: Int, nextTriggerMs: Long) {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_ALARMS_JSON, "[]") ?: "[]"
    try {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        if (obj.optInt("notifId", -1) == notifId) {
          obj.put("triggerAtMs", nextTriggerMs)
          break
        }
      }
      prefs.edit().putString(KEY_ALARMS_JSON, arr.toString()).apply()
    } catch (_: Exception) {
    }
  }

  fun restoreSavedAlarms(context: Context) {
    ensureChannel(context)
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_ALARMS_JSON, "[]") ?: "[]"
    val rawPlans = prefs.getString(KEY_MED_PLANS_JSON, "[]") ?: "[]"
    val savedPlansDate = prefs.getString(KEY_MED_PLANS_DATE, "") ?: ""
    val now = System.currentTimeMillis()
    val todayKey = calendarToDateKey(Calendar.getInstance().apply { timeInMillis = now })
    val sameDayAsSync = savedPlansDate == todayKey
    val medPlans = try {
      parseMedPlansArray(JSONArray(rawPlans))
    } catch (_: Exception) {
      emptyList()
    }
    try {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        val notifId = obj.optInt("notifId", -1)
        val todoId = obj.optString("id", "")
        val title = obj.optString("title", "⏰ QuickTodo 提醒")
        val body = obj.optString("body", "")
        val repeatRule = obj.optString("repeatRule", "")
        val slot = obj.optString("slot", "")
        val dosage = obj.optString("dosage", "")
        var triggerAtMs = obj.optLong("triggerAtMs", 0L)
        if (notifId <= 0 || body.isEmpty() || triggerAtMs <= 0L) continue
        if (repeatRule == REPEAT_RULE_MED_SLOT && slot.isNotEmpty() && medPlans.isNotEmpty()) {
          val next = computeNextMergedMedSlotAlarm(
            plans = medPlans,
            slotHHMM = slot,
            nowMs = now,
            todayDateKey = todayKey,
            skipDateKey = null,
            respectCheckedToday = sameDayAsSync
          ) ?: continue
          obj.put("id", next.todoIdCsv)
          obj.put("title", next.title)
          obj.put("body", next.body)
          obj.put("triggerAtMs", next.triggerAtMs)
          scheduleSingleAlarm(
            context,
            next.notifId,
            next.todoIdCsv,
            next.title,
            next.body,
            REPEAT_RULE_MED_SLOT,
            next.slot,
            "",
            next.triggerAtMs
          )
          continue
        }
        if (triggerAtMs <= now) {
          if (repeatRule.isNotEmpty()) {
            triggerAtMs = computeNextRepeatMs(triggerAtMs, repeatRule) ?: continue
            obj.put("triggerAtMs", triggerAtMs)
          } else {
            continue
          }
        }
        scheduleSingleAlarm(context, notifId, todoId, title, body, repeatRule, slot, dosage, triggerAtMs)
      }
      prefs.edit().putString(KEY_ALARMS_JSON, arr.toString()).apply()
    } catch (_: Exception) {
    }
  }

  fun saveWebDavConfigJson(context: Context, configJson: String) {
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      .edit()
      .putString(KEY_WEBDAV_CONFIG, configJson)
      .apply()
  }

  fun pushCheckinToWebDavSync(
    context: Context,
    todoIdOrCsv: String,
    slot: String,
    dateKey: String,
    checkedAt: String
  ): Boolean {
    if (todoIdOrCsv.isEmpty() || slot.isEmpty() || dateKey.isEmpty()) return false
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val rawCfg = prefs.getString(KEY_WEBDAV_CONFIG, "") ?: ""
    if (rawCfg.isBlank()) return false

    return try {
      val cfg = JSONObject(rawCfg)
      if (!cfg.optBoolean("enabled", false)) return false
      val serverUrl = cfg.optString("serverUrl", "").trim().trimEnd('/')
      if (!serverUrl.startsWith("http://") && !serverUrl.startsWith("https://")) return false
      val remoteDir = cfg.optString("remoteDir", "QuickTodo").trim().trim('/')
      val username = cfg.optString("username", "")
      val password = cfg.optString("password", "")

      val dirUrl = if (remoteDir.isEmpty()) serverUrl else "$serverUrl/$remoteDir"
      val jsonUrl = "$dirUrl/todos.json"
      val authHeader = "Basic " + Base64.encodeToString(
        "$username:$password".toByteArray(Charsets.UTF_8),
        Base64.NO_WRAP
      )

      val getConn = (URL(jsonUrl).openConnection() as HttpURLConnection).apply {
        requestMethod = "GET"
        connectTimeout = 8000
        readTimeout = 8000
        instanceFollowRedirects = true
        setRequestProperty("Authorization", authHeader)
        setRequestProperty("User-Agent", "QuickTodo/${BuildConfig.VERSION_NAME}")
      }
      val getCode = getConn.responseCode
      if (getCode !in 200..299) {
        getConn.disconnect()
        return false
      }
      val rawBytes = getConn.inputStream.use { it.readBytes() }
      getConn.disconnect()
      if (rawBytes.isEmpty()) return false
      val isGzip = rawBytes.size >= 2 &&
        rawBytes[0] == 0x1F.toByte() &&
        rawBytes[1] == 0x8B.toByte()
      val bodyText = if (isGzip) {
        GZIPInputStream(ByteArrayInputStream(rawBytes)).bufferedReader(Charsets.UTF_8).use {
          it.readText()
        }
      } else {
        String(rawBytes, Charsets.UTF_8)
      }
      if (bodyText.isBlank()) return false

      val root = JSONObject(bodyText)
      val medsArr = root.optJSONArray("medications") ?: return false
      val targetIds = todoIdOrCsv.split(",").map { it.trim() }.filter { it.isNotEmpty() }.toSet()
      if (targetIds.isEmpty()) return false

      var modified = false
      for (i in 0 until medsArr.length()) {
        val medObj = medsArr.optJSONObject(i) ?: continue
        val medId = medObj.optString("id", "").trim()
        if (!targetIds.contains(medId)) continue
        val checkins = medObj.optJSONObject("checkins") ?: JSONObject().also {
          medObj.put("checkins", it)
        }
        val dayObj = checkins.optJSONObject(dateKey) ?: JSONObject().also {
          checkins.put(dateKey, it)
        }
        if (dayObj.optString(slot, "").isEmpty()) {
          dayObj.put(slot, checkedAt)
          modified = true
        }
      }
      if (!modified) return true

      val isoFmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'", Locale.US).apply {
        timeZone = TimeZone.getTimeZone("UTC")
      }
      root.put("lastModified", isoFmt.format(Date()))

      val putBytes = ByteArrayOutputStream().use { bos ->
        GZIPOutputStream(bos).use { gz ->
          gz.write(root.toString().toByteArray(Charsets.UTF_8))
        }
        bos.toByteArray()
      }
      val putConn = (URL(jsonUrl).openConnection() as HttpURLConnection).apply {
        requestMethod = "PUT"
        connectTimeout = 8000
        readTimeout = 8000
        doOutput = true
        instanceFollowRedirects = true
        setRequestProperty("Authorization", authHeader)
        setRequestProperty("User-Agent", "QuickTodo/${BuildConfig.VERSION_NAME}")
        setRequestProperty("Content-Type", "application/gzip")
        setFixedLengthStreamingMode(putBytes.size)
      }
      putConn.outputStream.use { it.write(putBytes) }
      val putCode = putConn.responseCode
      try {
        (if (putCode in 200..299) putConn.inputStream else putConn.errorStream)?.close()
      } catch (_: Exception) {
      }
      putConn.disconnect()
      putCode in 200..299
    } catch (_: Exception) {
      false
    }
  }

  fun pushCheckinToWebDavAsync(
    context: Context,
    todoIdOrCsv: String,
    slot: String,
    dateKey: String,
    checkedAt: String,
    onDone: (() -> Unit)? = null
  ) {
    val appCtx = context.applicationContext
    Thread {
      try {
        pushCheckinToWebDavSync(appCtx, todoIdOrCsv, slot, dateKey, checkedAt)
      } finally {
        onDone?.invoke()
      }
    }.start()
  }

  fun recordPendingCheckin(
    context: Context,
    todoIdOrCsv: String,
    slot: String,
    dateKeyOverride: String? = null
  ): Pair<String, String> {
    val now = Date()
    val todayKey = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(now)
    val dateKey = dateKeyOverride?.trim()?.takeIf { it.isNotEmpty() } ?: todayKey
    val checkedAt = SimpleDateFormat("HH:mm", Locale.US).format(now)
    if (todoIdOrCsv.isEmpty() || slot.isEmpty()) return Pair(dateKey, checkedAt)
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_PENDING_CHECKINS, "[]") ?: "[]"

    val arr = try {
      JSONArray(raw)
    } catch (_: Exception) {
      JSONArray()
    }
    val checkedIds = HashSet<String>()
    for (part in todoIdOrCsv.split(",")) {
      val singleId = part.trim()
      if (singleId.isEmpty()) continue
      checkedIds.add(singleId)
      arr.put(
        JSONObject().apply {
          put("todoId", singleId)
          put("dateKey", dateKey)
          put("slot", slot)
          put("checkedAt", checkedAt)
        }
      )
    }
    val editor = prefs.edit().putString(KEY_PENDING_CHECKINS, arr.toString())

    // Also reflect today's check-in in cached med_plans_json so a reboot before app open won't re-fire
    if (dateKey == todayKey && checkedIds.isNotEmpty()) {
      val savedPlansDate = prefs.getString(KEY_MED_PLANS_DATE, "") ?: ""
      val rawPlans = prefs.getString(KEY_MED_PLANS_JSON, "[]") ?: "[]"
      if (savedPlansDate == todayKey && rawPlans != "[]") {
        try {
          val plansArr = JSONArray(rawPlans)
          var modified = false
          for (i in 0 until plansArr.length()) {
            val obj = plansArr.optJSONObject(i) ?: continue
            val planId = obj.optString("id", "").trim()
            if (!checkedIds.contains(planId)) continue
            val checkedArr = obj.optJSONArray("checkedTodaySlots") ?: JSONArray().also {
              obj.put("checkedTodaySlots", it)
            }
            var exists = false
            for (j in 0 until checkedArr.length()) {
              if (checkedArr.optString(j, "").trim() == slot) {
                exists = true
                break
              }
            }
            if (!exists) {
              checkedArr.put(slot)
              modified = true
            }
          }
          if (modified) {
            editor.putString(KEY_MED_PLANS_JSON, plansArr.toString())
          }
        } catch (_: Exception) {
        }
      }
    }

    editor.apply()
    return Pair(dateKey, checkedAt)
  }

  fun consumePendingCheckinsJson(context: Context): String {
    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val raw = prefs.getString(KEY_PENDING_CHECKINS, "[]") ?: "[]"
    if (raw != "[]") {
      prefs.edit().putString(KEY_PENDING_CHECKINS, "[]").apply()
    }
    return raw
  }

  @Suppress("DEPRECATION")
  fun wakeScreenBriefly(context: Context) {
    try {
      val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
      val flags = PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
        PowerManager.ACQUIRE_CAUSES_WAKEUP or
        PowerManager.ON_AFTER_RELEASE
      val wl = pm.newWakeLock(flags, "QuickTodo:ReminderWake")
      wl.setReferenceCounted(false)
      wl.acquire(7000L)
    } catch (_: Exception) {
    }
  }

  fun dispatchAlarmAlert(
    context: Context,
    notifId: Int,
    todoId: String,
    title: String,
    body: String,
    slot: String,
    dosage: String
  ) {
    wakeScreenBriefly(context)

    // Prefer ForegroundService (exempted for setAlarmClock exact alarms!) so ColorOS never
    // freezes/mutes background MediaPlayer playback when BroadcastReceiver returns.
    try {
      val svcIntent = Intent(context, ReminderPlaybackService::class.java).apply {
        putExtra(EXTRA_NOTIF_ID, notifId)
        putExtra(EXTRA_TODO_ID, todoId)
        putExtra(EXTRA_TITLE, title)
        putExtra(EXTRA_BODY, body)
        putExtra(EXTRA_SLOT, slot)
        putExtra(EXTRA_DOSAGE, dosage)
      }
      ContextCompat.startForegroundService(context, svcIntent)
      return
    } catch (_: Exception) {
    }

    // Fallback if ForegroundService start is ever denied: let SystemUI play channel sound too!
    playAlertSound(context, loop = false, maxDurationMs = 5500L, withVibration = true)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS
      ) == PackageManager.PERMISSION_GRANTED
      if (!granted) return
    }
    val notif = buildAlarmNotification(
      context, notifId, todoId, title, body, slot, dosage, silentChannel = false
    )
    NotificationManagerCompat.from(context).notify(notifId, notif)
  }
}

class ReminderPlaybackService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val notifId = intent?.getIntExtra(ReminderAlarmHelper.EXTRA_NOTIF_ID, 9999) ?: 9999
    val todoId = intent?.getStringExtra(ReminderAlarmHelper.EXTRA_TODO_ID) ?: ""
    val title = intent?.getStringExtra(ReminderAlarmHelper.EXTRA_TITLE) ?: "⏰ QuickTodo 提醒"
    val body = intent?.getStringExtra(ReminderAlarmHelper.EXTRA_BODY) ?: "你有一条待办提醒到点了"
    val slot = intent?.getStringExtra(ReminderAlarmHelper.EXTRA_SLOT) ?: ""
    val dosage = intent?.getStringExtra(ReminderAlarmHelper.EXTRA_DOSAGE) ?: ""

    val notification = ReminderAlarmHelper.buildAlarmNotification(
      this,
      notifId,
      todoId,
      title,
      body,
      slot,
      dosage,
      silentChannel = true
    )

    ReminderAlarmHelper.removeForegroundOnDestroy = false
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        startForeground(
          notifId,
          notification,
          ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        )
      } else {
        startForeground(notifId, notification)
      }
      ReminderAlarmHelper.activeForegroundNotifId = notifId
    } catch (_: Exception) {
      ReminderAlarmHelper.activeForegroundNotifId = -1
      NotificationManagerCompat.from(this).notify(notifId, notification)
    }

    // Play the chosen sound synchronously inside the live ForegroundService so it is never frozen!
    ReminderAlarmHelper.playAlertSound(
      context = applicationContext,
      loop = false,
      maxDurationMs = 6000L,
      withVibration = true,
      onDone = {
        detachAndStop()
      }
    )

    return START_NOT_STICKY
  }

  private fun detachAndStop() {
    ReminderAlarmHelper.activeForegroundNotifId = -1
    val shouldRemove = ReminderAlarmHelper.removeForegroundOnDestroy
    ReminderAlarmHelper.removeForegroundOnDestroy = false
    try {
      val mode = if (shouldRemove) STOP_FOREGROUND_REMOVE else STOP_FOREGROUND_DETACH
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
        stopForeground(mode)
      } else {
        @Suppress("DEPRECATION")
        stopForeground(shouldRemove)
      }
    } catch (_: Exception) {
    }
    stopSelf()
  }

  override fun onDestroy() {
    ReminderAlarmHelper.activeForegroundNotifId = -1
    if (ReminderAlarmHelper.removeForegroundOnDestroy) {
      ReminderAlarmHelper.removeForegroundOnDestroy = false
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
          stopForeground(STOP_FOREGROUND_REMOVE)
        } else {
          @Suppress("DEPRECATION")
          stopForeground(true)
        }
      } catch (_: Exception) {
      }
    }
    super.onDestroy()
  }
}

class ReminderAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val notifId = intent.getIntExtra(ReminderAlarmHelper.EXTRA_NOTIF_ID, 9999)
    val todoId = intent.getStringExtra(ReminderAlarmHelper.EXTRA_TODO_ID) ?: ""
    val title = intent.getStringExtra(ReminderAlarmHelper.EXTRA_TITLE) ?: "⏰ QuickTodo 提醒"
    val body = intent.getStringExtra(ReminderAlarmHelper.EXTRA_BODY) ?: "你有一条待办提醒到点了"
    val repeatRule = intent.getStringExtra(ReminderAlarmHelper.EXTRA_REPEAT_RULE) ?: ""
    val slot = intent.getStringExtra(ReminderAlarmHelper.EXTRA_SLOT) ?: ""
    val dosage = intent.getStringExtra(ReminderAlarmHelper.EXTRA_DOSAGE) ?: ""
    val triggerMs = intent.getLongExtra(ReminderAlarmHelper.EXTRA_TRIGGER_MS, System.currentTimeMillis())

    ReminderAlarmHelper.dispatchAlarmAlert(context, notifId, todoId, title, body, slot, dosage)
    ReminderAlarmHelper.recordFiredNotification(context.applicationContext, notifId, todoId, slot)

    if (repeatRule == "med_slot" && slot.isNotEmpty()) {
      ReminderAlarmHelper.rescheduleMedSlotAfterFire(context, slot, triggerMs)
    } else if (repeatRule.isNotEmpty()) {
      val nextMs = ReminderAlarmHelper.computeNextRepeatMs(triggerMs, repeatRule)
      if (nextMs != null) {
        ReminderAlarmHelper.scheduleSingleAlarm(
          context,
          notifId,
          todoId,
          title,
          body,
          repeatRule,
          slot,
          dosage,
          nextMs
        )
        ReminderAlarmHelper.updateSavedAlarmTime(context, notifId, nextMs)
      }
    }
  }
}

class ReminderStopSoundReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val notifId = intent.getIntExtra(ReminderAlarmHelper.EXTRA_NOTIF_ID, -1)
    if (notifId > 0) {
      ReminderAlarmHelper.clearFiredNotification(context.applicationContext, notifId)
    }
    ReminderAlarmHelper.stopAllAlertEffects(context)
    try {
      context.stopService(Intent(context, ReminderPlaybackService::class.java))
    } catch (_: Exception) {
    }
  }
}

class ReminderNotificationActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    val notifId = intent.getIntExtra(ReminderAlarmHelper.EXTRA_NOTIF_ID, -1)
    val todoId = intent.getStringExtra(ReminderAlarmHelper.EXTRA_TODO_ID) ?: ""
    val slot = intent.getStringExtra(ReminderAlarmHelper.EXTRA_SLOT) ?: ""
    val dateKey = intent.getStringExtra(ReminderAlarmHelper.EXTRA_DATE_KEY) ?: ""

    ReminderAlarmHelper.stopAllAlertEffects(context)
    ReminderAlertActivity.dismissIfShowing()

    if (action.startsWith(ReminderAlarmHelper.ACTION_MED_CHECKIN_PREFIX)) {
      val baseId = ReminderAlarmHelper.canonicalBaseNotifId(todoId, slot, notifId)
      if (baseId > 0) {
        ReminderAlarmHelper.dismissNotificationAndSnooze(context, baseId)
      }
      if (notifId > 0 && notifId != baseId) {
        ReminderAlarmHelper.dismissNotificationAndSnooze(context, notifId)
      }
      ReminderAlarmHelper.clearFiredNotification(context.applicationContext, notifId, todoId, slot)
      if (slot.isNotEmpty() && todoId.isNotEmpty()) {
        if (todoId == "test_alarm") {
          Toast.makeText(
            context.applicationContext,
            "✓ 测试打卡成功（不会写入正式数据）",
            Toast.LENGTH_SHORT
          ).show()
        } else {
          ReminderAlarmHelper.dismissActiveNotificationsBySlot(context, slot)
          val (recordedDate, recordedAt) = ReminderAlarmHelper.recordPendingCheckin(
            context.applicationContext,
            todoId,
            slot,
            dateKey.ifBlank { null }
          )
          MainActivity.notifyPendingCheckinsUpdated()
          val msg = if (todoId.contains(",")) "✓ 已全部打卡（$slot）" else "✓ 已打卡（$slot）"
          Toast.makeText(context.applicationContext, msg, Toast.LENGTH_SHORT).show()
          // Push directly to WebDAV in background so PC sees the check-in even when phone app is closed/locked
          val pendingResult = goAsync()
          ReminderAlarmHelper.pushCheckinToWebDavAsync(
            context.applicationContext,
            todoId,
            slot,
            recordedDate,
            recordedAt
          ) {
            try {
              pendingResult.finish()
            } catch (_: Exception) {
            }
          }
        }
      }
    } else if (action.startsWith(ReminderAlarmHelper.ACTION_MED_SNOOZE_PREFIX)) {
      val title = intent.getStringExtra(ReminderAlarmHelper.EXTRA_TITLE) ?: "⏰ QuickTodo 提醒"
      val body = intent.getStringExtra(ReminderAlarmHelper.EXTRA_BODY) ?: "你有一条待办提醒到点了"
      val dosage = intent.getStringExtra(ReminderAlarmHelper.EXTRA_DOSAGE) ?: ""
      ReminderAlarmHelper.scheduleSnoozeAlarm(
        context.applicationContext,
        notifId,
        todoId,
        title,
        body,
        slot,
        dosage
      )
      Toast.makeText(context.applicationContext, "已推迟 10 分钟再提醒", Toast.LENGTH_SHORT).show()
    }
  }
}

class ReminderBootReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    if (
      action == Intent.ACTION_BOOT_COMPLETED ||
      action == Intent.ACTION_MY_PACKAGE_REPLACED ||
      action == "android.intent.action.QUICKBOOT_POWERON"
    ) {
      ReminderAlarmHelper.restoreSavedAlarms(context)
    }
  }
}
