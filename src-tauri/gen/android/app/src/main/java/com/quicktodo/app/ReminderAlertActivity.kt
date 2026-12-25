package com.quicktodo.app

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.NotificationManagerCompat
import java.lang.ref.WeakReference
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class ReminderAlertActivity : AppCompatActivity() {
  companion object {
    @Volatile
    private var activeRef: WeakReference<ReminderAlertActivity>? = null

    fun dismissIfShowing() {
      val act = activeRef?.get() ?: return
      act.runOnUiThread {
        if (!act.isFinishing && !act.isDestroyed) {
          act.finish()
        }
      }
    }

    fun dismissIfMatching(
      notifId: Int = -1,
      snoozeId: Int = -1,
      todoId: String = "",
      slot: String = ""
    ) {
      val act = activeRef?.get() ?: return
      val actNotifId = act.notifId
      val actTodoId = act.todoId.trim()
      val actSlot = act.slotText.trim()
      val cleanTodoId = todoId.trim()
      val cleanSlot = slot.trim()
      val matches =
        (notifId > 0 && actNotifId == notifId) ||
          (snoozeId > 0 && actNotifId == snoozeId) ||
          (cleanSlot.isNotEmpty() && actSlot == cleanSlot) ||
          (cleanSlot.isEmpty() && cleanTodoId.isNotEmpty() && actSlot.isEmpty() && actTodoId == cleanTodoId)
      if (!matches) return
      act.runOnUiThread {
        if (!act.isFinishing && !act.isDestroyed) {
          act.finish()
        }
      }
    }
  }

  @Volatile
  private var notifId: Int = 9999
  @Volatile
  private var todoId: String = ""
  @Volatile
  private var slotText: String = ""
  private var dosageText: String = ""
  private var titleText: String = "⏰ QuickTodo 提醒"
  private var bodyText: String = ""

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    activeRef = WeakReference(this)
    setupLockScreenFlags()
    readIntentData(intent)
    setContentView(buildUi())
    ReminderAlarmHelper.playAlertSound(
      context = applicationContext,
      loop = true,
      maxDurationMs = 30_000L,
      withVibration = true
    )
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    readIntentData(intent)
    setContentView(buildUi())
    ReminderAlarmHelper.playAlertSound(
      context = applicationContext,
      loop = true,
      maxDurationMs = 30_000L,
      withVibration = true
    )
  }

  override fun onDestroy() {
    if (activeRef?.get() === this) {
      activeRef = null
    }
    ReminderAlarmHelper.stopAllAlertEffects(applicationContext)
    super.onDestroy()
  }

  private fun readIntentData(intent: Intent?) {
    notifId = intent?.getIntExtra(ReminderAlarmHelper.EXTRA_NOTIF_ID, 9999) ?: 9999
    todoId = intent?.getStringExtra(ReminderAlarmHelper.EXTRA_TODO_ID) ?: ""
    slotText = intent?.getStringExtra(ReminderAlarmHelper.EXTRA_SLOT) ?: ""
    dosageText = intent?.getStringExtra(ReminderAlarmHelper.EXTRA_DOSAGE) ?: ""
    titleText = intent?.getStringExtra(ReminderAlarmHelper.EXTRA_TITLE) ?: "⏰ QuickTodo 提醒"
    bodyText = intent?.getStringExtra(ReminderAlarmHelper.EXTRA_BODY) ?: "你有一条待办提醒到点了"
  }

  @Suppress("DEPRECATION")
  private fun setupLockScreenFlags() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    }
    window.addFlags(
      WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
        WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
        WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
    )
  }

  private fun dp(v: Int): Int {
    return TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      v.toFloat(),
      resources.displayMetrics
    ).toInt()
  }

  private fun makeRoundedBg(colorHex: String, radiusDp: Int): GradientDrawable {
    return GradientDrawable().apply {
      shape = GradientDrawable.RECTANGLE
      cornerRadius = dp(radiusDp).toFloat()
      setColor(Color.parseColor(colorHex))
    }
  }

  private fun buildUi(): LinearLayout {
    val timeStr = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date())

    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(Color.parseColor("#0F1320"))
      setPadding(dp(24), dp(48), dp(24), dp(40))
    }

    val badgeView = TextView(this).apply {
      text = if (titleText.isNotEmpty()) titleText else "⏰ QuickTodo 定时提醒"
      setTextColor(Color.parseColor("#93A8FF"))
      textSize = 15f
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
    }
    root.addView(badgeView)

    val timeView = TextView(this).apply {
      text = timeStr
      setTextColor(Color.WHITE)
      textSize = 56f
      typeface = Typeface.create("sans-serif-light", Typeface.BOLD)
      gravity = Gravity.CENTER
      setPadding(0, dp(10), 0, dp(24))
    }
    root.addView(timeView)

    val card = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      background = makeRoundedBg("#1B2133", 20)
      setPadding(dp(22), dp(22), dp(22), dp(22))
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT
      ).apply {
        bottomMargin = dp(28)
      }
    }

    val isMultiMed = todoId.contains(",")
    val contentView = TextView(this).apply {
      text = bodyText
      setTextColor(Color.parseColor("#F3F6FF"))
      textSize = if (isMultiMed) 18f else 20f
      typeface = Typeface.DEFAULT_BOLD
      gravity = if (bodyText.contains("\n")) Gravity.START else Gravity.CENTER
      setLineSpacing(dp(8).toFloat(), 1f)
    }
    card.addView(contentView)
    root.addView(card)

    val btnParams = { bottomGap: Int ->
      LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        dp(52)
      ).apply {
        bottomMargin = dp(bottomGap)
      }
    }

    val primaryBtn = Button(this).apply {
      text = if (slotText.isNotEmpty()) {
        if (isMultiMed) "✓ 全部已服 / 一键打卡（$slotText）" else "✓ 已服 / 打卡（$slotText）"
      } else {
        "知道了 / 关闭"
      }
      setTextColor(Color.WHITE)
      textSize = 16f
      typeface = Typeface.DEFAULT_BOLD
      isAllCaps = false
      background = makeRoundedBg(if (slotText.isNotEmpty()) "#10B981" else "#4F6EF7", 14)
      layoutParams = btnParams(12)
      setOnClickListener {
        ReminderAlarmHelper.stopAllAlertEffects(applicationContext)
        val baseId = ReminderAlarmHelper.canonicalBaseNotifId(todoId, slotText, notifId)
        if (baseId > 0) {
          ReminderAlarmHelper.dismissNotificationAndSnooze(applicationContext, baseId)
        }
        if (notifId > 0 && notifId != baseId) {
          ReminderAlarmHelper.dismissNotificationAndSnooze(applicationContext, notifId)
        }
        ReminderAlarmHelper.clearFiredNotification(applicationContext, notifId, todoId, slotText)
        if (slotText.isNotEmpty() && todoId.isNotEmpty()) {
          if (todoId == "test_alarm") {
            Toast.makeText(applicationContext, "✓ 测试打卡成功（不会写入正式数据）", Toast.LENGTH_SHORT).show()
          } else {
            ReminderAlarmHelper.dismissActiveNotificationsBySlot(applicationContext, slotText)
            val (recordedDate, recordedAt) = ReminderAlarmHelper.recordPendingCheckin(
              applicationContext,
              todoId,
              slotText
            )
            MainActivity.notifyPendingCheckinsUpdated()
            ReminderAlarmHelper.pushCheckinToWebDavAsync(
              applicationContext,
              todoId,
              slotText,
              recordedDate,
              recordedAt
            )
            val msg = if (isMultiMed) "已全部打卡（$slotText）" else "已打卡（$slotText）"
            Toast.makeText(applicationContext, msg, Toast.LENGTH_SHORT).show()
          }
        }
        finish()
      }
    }
    root.addView(primaryBtn)

    val snoozeBtn = Button(this).apply {
      text = "10 分钟后再提醒"
      setTextColor(Color.parseColor("#E2E8F8"))
      textSize = 15f
      isAllCaps = false
      background = makeRoundedBg("#262E45", 14)
      layoutParams = btnParams(12)
      setOnClickListener {
        ReminderAlarmHelper.stopAllAlertEffects(applicationContext)
        ReminderAlarmHelper.scheduleSnoozeAlarm(
          applicationContext,
          notifId,
          todoId,
          titleText,
          bodyText,
          slotText,
          dosageText
        )
        Toast.makeText(applicationContext, "已推迟 10 分钟再提醒", Toast.LENGTH_SHORT).show()
        finish()
      }
    }
    root.addView(snoozeBtn)

    val openBtn = Button(this).apply {
      text = "打开 QuickTodo"
      setTextColor(Color.parseColor("#9BA6C2"))
      textSize = 14f
      isAllCaps = false
      background = makeRoundedBg("#161B29", 14)
      layoutParams = btnParams(0)
      setOnClickListener {
        ReminderAlarmHelper.stopAllAlertEffects(applicationContext)
        NotificationManagerCompat.from(this@ReminderAlertActivity).cancel(notifId)
        ReminderAlarmHelper.clearFiredNotification(applicationContext, notifId, todoId, slotText)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
          km?.requestDismissKeyguard(this@ReminderAlertActivity, null)
        }
        val launch = packageManager.getLaunchIntentForPackage(packageName)
          ?: Intent(this@ReminderAlertActivity, MainActivity::class.java)
        launch.flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
        startActivity(launch)
        finish()
      }
    }
    root.addView(openBtn)

    return root
  }
}
