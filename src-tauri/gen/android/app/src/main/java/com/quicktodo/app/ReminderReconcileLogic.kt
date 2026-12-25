package com.quicktodo.app

internal object ReminderReconcileLogic {
  const val TEST_ALARM_ID = "test_alarm"
  const val TEST_ALARM_NOTIF_ID = 888888
  const val SNOOZE_NOTIF_OFFSET = 100000

  fun stableId(rawId: String): Int {
    var hash = 2166136261L
    for (b in rawId.toByteArray(Charsets.UTF_8)) {
      hash = hash xor (b.toLong() and 0xffL)
      hash = (hash * 16777619L) and 0xffffffffL
    }
    val positive = (hash and 0x7fffffffL).toInt()
    return if (positive < 1000) positive + 1000 else positive
  }

  fun isTestNotification(notifId: Int, todoId: String): Boolean {
    return todoId.trim() == TEST_ALARM_ID ||
      notifId == TEST_ALARM_NOTIF_ID ||
      notifId == TEST_ALARM_NOTIF_ID + SNOOZE_NOTIF_OFFSET
  }

  fun canonicalBaseNotifId(todoId: String, slot: String, fallbackNotifId: Int): Int {
    val cleanTodoId = todoId.trim()
    val cleanSlot = slot.trim()
    return when {
      isTestNotification(fallbackNotifId, cleanTodoId) -> TEST_ALARM_NOTIF_ID
      cleanSlot.isNotEmpty() -> stableId("med_slot#$cleanSlot")
      cleanTodoId.isNotEmpty() -> stableId(cleanTodoId)
      else -> fallbackNotifId
    }
  }

  fun shouldKeepNotification(
    notifId: Int,
    todoId: String,
    slot: String,
    stillPendingNotifIds: Set<Int>,
    stillPendingTodoIds: Set<String>,
    stillPendingMedSlots: Set<String>
  ): Boolean {
    val cleanTodoId = todoId.trim()
    val cleanSlot = slot.trim()
    if (isTestNotification(notifId, cleanTodoId)) {
      return true
    }
    if (cleanSlot.isNotEmpty()) {
      return stillPendingMedSlots.contains(cleanSlot) || stillPendingNotifIds.contains(notifId)
    }
    if (cleanTodoId.isNotEmpty()) {
      return stillPendingTodoIds.contains(cleanTodoId)
    }
    return true
  }
}
