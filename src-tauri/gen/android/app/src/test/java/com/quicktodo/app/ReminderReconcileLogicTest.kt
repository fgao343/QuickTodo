package com.quicktodo.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderReconcileLogicTest {

  @Test
  fun stableIdMatchesOriginalFnv1aBehavior() {
    val id1 = ReminderReconcileLogic.stableId("todo_abc123")
    val id2 = ReminderReconcileLogic.stableId("todo_abc123")
    assertEquals(id1, id2)
    assertTrue(id1 >= 1000)

    var hash = 2166136261L
    for (b in "med_slot#08:30".toByteArray(Charsets.UTF_8)) {
      hash = hash xor (b.toLong() and 0xffL)
      hash = (hash * 16777619L) and 0xffffffffL
    }
    val expected = (hash and 0x7fffffffL).toInt().let { if (it < 1000) it + 1000 else it }
    assertEquals(expected, ReminderReconcileLogic.stableId("med_slot#08:30"))
  }

  @Test
  fun oneShotTodoKeptWhilePendingAndDismissedAfterCompletionOrDeletion() {
    val todoId = "abc123def456"
    val baseId = ReminderReconcileLogic.stableId(todoId)
    val snoozedId = baseId + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET
    val doubleSnoozedId = snoozedId + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET

    assertTrue(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = baseId,
        todoId = todoId,
        slot = "",
        stillPendingNotifIds = setOf(baseId),
        stillPendingTodoIds = setOf(todoId),
        stillPendingMedSlots = emptySet()
      )
    )
    assertTrue(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = snoozedId,
        todoId = todoId,
        slot = "",
        stillPendingNotifIds = setOf(baseId),
        stillPendingTodoIds = setOf(todoId),
        stillPendingMedSlots = emptySet()
      )
    )

    // Completed/deleted/cleared: omitted from stillPending* sets
    assertFalse(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = baseId,
        todoId = todoId,
        slot = "",
        stillPendingNotifIds = emptySet(),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = emptySet()
      )
    )
    assertFalse(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = snoozedId,
        todoId = todoId,
        slot = "",
        stillPendingNotifIds = emptySet(),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = emptySet()
      )
    )
    assertFalse(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = doubleSnoozedId,
        todoId = todoId,
        slot = "",
        stillPendingNotifIds = emptySet(),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = emptySet()
      )
    )
  }

  @Test
  fun repeatingTodoDismissedOnceReminderAdvancesToFuture() {
    val todoId = "repeat_todo_1"
    val baseId = ReminderReconcileLogic.stableId(todoId)

    // Once advanced > 30s into the future, it is excluded from stillPendingTodoIds
    assertFalse(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = baseId,
        todoId = todoId,
        slot = "",
        stillPendingNotifIds = emptySet(),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = emptySet()
      )
    )
  }

  @Test
  fun medSlotKeptWhileUncheckedAndDismissedAfterCheckinOrRemoval() {
    val slot = "08:30"
    val baseId = ReminderReconcileLogic.stableId("med_slot#$slot")
    val snoozedId = baseId + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET

    assertTrue(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = baseId,
        todoId = "med1,med2",
        slot = slot,
        stillPendingNotifIds = setOf(baseId),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = setOf(slot)
      )
    )
    assertTrue(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = snoozedId,
        todoId = "med1,med2",
        slot = slot,
        stillPendingNotifIds = setOf(baseId),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = setOf(slot)
      )
    )
    assertFalse(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = baseId,
        todoId = "med1,med2",
        slot = slot,
        stillPendingNotifIds = emptySet(),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = emptySet()
      )
    )
    assertFalse(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = snoozedId,
        todoId = "med1,med2",
        slot = slot,
        stillPendingNotifIds = emptySet(),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = emptySet()
      )
    )
  }

  @Test
  fun testAlarmAndUnknownNotificationsAreNeverDismissed() {
    assertTrue(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = ReminderReconcileLogic.TEST_ALARM_NOTIF_ID,
        todoId = ReminderReconcileLogic.TEST_ALARM_ID,
        slot = "测试",
        stillPendingNotifIds = emptySet(),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = emptySet()
      )
    )
    assertTrue(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = ReminderReconcileLogic.TEST_ALARM_NOTIF_ID + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET,
        todoId = "",
        slot = "",
        stillPendingNotifIds = emptySet(),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = emptySet()
      )
    )
    assertTrue(
      ReminderReconcileLogic.shouldKeepNotification(
        notifId = 12345,
        todoId = "",
        slot = "",
        stillPendingNotifIds = emptySet(),
        stillPendingTodoIds = emptySet(),
        stillPendingMedSlots = emptySet()
      )
    )
  }

  @Test
  fun canonicalBaseNotifIdIsStableAcrossSnoozeOffsets() {
    val todoId = "todo_xyz"
    val expectedTodoBase = ReminderReconcileLogic.stableId(todoId)
    assertEquals(
      expectedTodoBase,
      ReminderReconcileLogic.canonicalBaseNotifId(todoId, "", expectedTodoBase)
    )
    assertEquals(
      expectedTodoBase,
      ReminderReconcileLogic.canonicalBaseNotifId(
        todoId,
        "",
        expectedTodoBase + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET
      )
    )
    assertEquals(
      expectedTodoBase,
      ReminderReconcileLogic.canonicalBaseNotifId(
        todoId,
        "",
        expectedTodoBase + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET * 2
      )
    )

    val expectedMedBase = ReminderReconcileLogic.stableId("med_slot#20:00")
    assertEquals(
      expectedMedBase,
      ReminderReconcileLogic.canonicalBaseNotifId(
        "m1,m2",
        "20:00",
        expectedMedBase + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET
      )
    )

    assertEquals(
      ReminderReconcileLogic.TEST_ALARM_NOTIF_ID,
      ReminderReconcileLogic.canonicalBaseNotifId(
        ReminderReconcileLogic.TEST_ALARM_ID,
        "测试",
        ReminderReconcileLogic.TEST_ALARM_NOTIF_ID + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET
      )
    )
    assertEquals(
      ReminderReconcileLogic.TEST_ALARM_NOTIF_ID,
      ReminderReconcileLogic.canonicalBaseNotifId(
        "",
        "",
        ReminderReconcileLogic.TEST_ALARM_NOTIF_ID + ReminderReconcileLogic.SNOOZE_NOTIF_OFFSET
      )
    )
  }
}
