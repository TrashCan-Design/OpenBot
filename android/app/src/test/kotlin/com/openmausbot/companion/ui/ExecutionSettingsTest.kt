package com.openmausbot.companion.ui

import androidx.compose.runtime.saveable.SaverScope
import com.openmausbot.companion.core.ExecutionLimit
import com.openmausbot.companion.core.ExecutionPolicy
import com.openmausbot.companion.core.RoutineExecution
import com.openmausbot.companion.core.RoutineInput
import com.openmausbot.companion.core.RoutineSchedule
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ExecutionSettingsTest {
    private val input = RoutineInput(
        "Name", "Do this", "b1", schedule = RoutineSchedule.daily("08:00", listOf(1)),
        timeoutMinutes = 55,
    )

    @Test
    fun newServerIntervalsInheritTheWorkspaceLimit() {
        assertNull(RoutineRules.intervalTimeoutOnFirstSelection(null, defaultAlreadyApplied = false, serverExecution = true))
        assertEquals(30, RoutineRules.intervalTimeoutOnFirstSelection(null, defaultAlreadyApplied = false, serverExecution = false))
        assertEquals(21, RoutineRules.intervalTimeoutOnFirstSelection(21, defaultAlreadyApplied = true, serverExecution = true))
    }

    @Test
    fun ownerFieldsValidateBeforeCommittingBothFlagsAndAllSixLimits() {
        val policy = ExecutionPolicy(true, true, 60, 1440, 15, 5, 2, 1440)
        val fields = ExecutionLimit.entries.associateWith { policy[it].toString() }
        assertEquals(policy, policy.withLimits(fields))
        assertEquals(policy.copy(disconnectMinutes = 7), policy.withLimits(fields + (ExecutionLimit.DISCONNECT to "7")))
        for (field in ExecutionLimit.entries) {
            assertNull(policy.withLimits(fields - field))
            assertNull(policy.withLimits(fields + (field to "")))
            assertNull(policy.withLimits(fields + (field to "1.5")))
        }
    }

    @Test
    fun recreationKeepsTheOriginalAndEditedRoutineLimitsAndNeverTouchesAnUneditedPatch() {
        val original = RoutineLimitsDraft(RoutineExecution(queueMinutes = 270, approvalMinutes = 42))
        assertEquals(input, restore(original).applyTo(input))
        val edited = original.copy(values = original.values + (ExecutionLimit.QUEUE to "") + (ExecutionLimit.GRACE to "20"))
        val restored = restore(edited)
        assertTrue(restored.modified)
        assertEquals(edited, restored)
        assertEquals(input.copy(execution = RoutineExecution(approvalMinutes = 42, graceMinutes = 20)), restored.applyTo(input))
        val reversed = restored.copy(values = restored.original)
        assertEquals(input, reversed.applyTo(input))
        assertFalse(reversed.modified)
    }

    @Test
    fun editingTheLastOverrideToBlankClearsItWhileNewRoutinesInheritWithoutAField() {
        val seed = RoutineLimitsDraft(RoutineExecution(retentionMinutes = 30))
        val clear = seed.copy(values = seed.values + (ExecutionLimit.RETENTION to ""))
        assertEquals(input.copy(clearExecution = true), restore(clear).applyTo(input))
        assertEquals(input, RoutineLimitsDraft(null).applyTo(input))
    }

    @Test
    fun invalidInputSurvivesRecreationAndCannotBecomeAnAccidentalClear() {
        val seed = RoutineLimitsDraft(RoutineExecution(graceMinutes = 5))
        val restored = restore(seed.copy(values = seed.values + (ExecutionLimit.GRACE to "hello")))
        assertFalse(restored.valid)
        assertFailsWith<IllegalArgumentException> { restored.applyTo(input) }
    }

    private fun restore(draft: RoutineLimitsDraft): RoutineLimitsDraft {
        val saver = RoutineLimitsDraft.Saver
        val saved = with(saver) { SaverScope { true }.save(draft) }
        return requireNotNull(saver.restore(requireNotNull(saved)))
    }
}
