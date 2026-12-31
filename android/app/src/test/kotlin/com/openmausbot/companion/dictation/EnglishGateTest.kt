package com.openmausbot.companion.dictation

import kotlin.math.*
import kotlin.test.*

class EnglishGateTest {
    private val silent = ShortArray(1600)
    private val signal = ShortArray(1600) { (3000 * sin(it * Math.PI / 20)).toInt().toShort() }

    @Test fun silenceAndStartupNoiseDoNotOpenTheGate() {
        val gate = EnglishGate()
        repeat(3) { gate.push(signal) }
        repeat(3) { gate.push(silent) }
        assertFalse(gate.calibrated)
        gate.push(silent)
        assertTrue(gate.calibrated)
        repeat(196) { assertFalse(gate.push(silent)) }
        assertTrue(gate.snapshot().isEmpty())
    }

    @Test fun normalizesSpeechAndRetainsPadding() {
        val gate = EnglishGate()
        repeat(15) { gate.push(silent) }
        repeat(10) { assertFalse(gate.push(signal)) }
        repeat(12) { assertFalse(gate.push(silent)) }
        assertTrue(gate.push(silent))
        val clip = gate.snapshot()
        assertEquals(16 * 1600, clip.size)
        assertEquals(0.08, sqrt(clip.sumOf { it.toDouble() * it } / clip.size), 0.001)
    }

    @Test fun voiceRequiresThirtyConsecutiveQuietFramesAcrossSegments() {
        val gate = EnglishGate(voice = true)
        repeat(20) { assertFalse(gate.push(silent)) }
        repeat(10) { assertFalse(gate.push(signal)) }
        repeat(29) { assertFalse(gate.push(silent)) }
        repeat(107) { assertFalse(gate.push(signal)) }
        assertTrue(gate.segmentFull)
        assertTrue(gate.takeSegment().isNotEmpty())
        repeat(29) { assertFalse(gate.push(silent)) }
        assertTrue(gate.push(silent))
        assertTrue(gate.paused)
    }

    @Test fun capsUtterances() {
        val gate = EnglishGate()
        repeat(7) { gate.push(silent) }
        repeat(149) { assertFalse(gate.push(signal)) }
        assertTrue(gate.push(signal))
        assertEquals(240000, gate.snapshot().size)
    }
}
