package com.openmausbot.companion.dictation

import kotlin.math.sqrt
import kotlin.math.tan

internal class EnglishGate(private val voice: Boolean = false) {
    private data class Frame(val audio: FloatArray, val rms: Double)
    private val pre = ArrayDeque<Frame>()
    private val frames = mutableListOf<Frame>()
    private val calibration = mutableListOf<Double>()
    private var skip = 3
    private var threshold = 0.007
    private var quiet = 0
    private val k = tan(Math.PI * 40 / 16000)
    private val gain = 1 / (1 + sqrt(2.0) * k + k * k)
    private val a1 = 2 * (k * k - 1) * gain
    private val a2 = (1 - sqrt(2.0) * k + k * k) * gain
    private var z1 = 0.0
    private var z2 = 0.0
    private var speaking = false
    val paused get() = quiet >= if (voice) 30 else 13
    val segmentFull get() = frames.size >= 150
    val calibrated get() = calibration.size == 4
    val partialReady get() = frames.size >= 3

    fun push(samples: ShortArray): Boolean {
        require(samples.size == 1600)
        var energy = 0.0
        val audio = FloatArray(samples.size) {
            val x = samples[it] / 32768.0 * gain
            val y = x + z1
            z1 = -2 * x - a1 * y + z2
            z2 = x - a2 * y
            energy += y * y
            y.toFloat()
        }
        val frame = Frame(audio, sqrt(energy / audio.size))
        when {
            skip > 0 -> skip--
            calibration.size < 4 -> {
                calibration.add(frame.rms)
                if (calibration.size == 4) {
                    calibration.sort()
                    threshold = maxOf(0.007, (calibration[1] + calibration[2]) * 1.25)
                }
            }
            !speaking && frame.rms <= threshold -> {
                if (pre.size == 4) pre.removeFirst()
                pre.add(frame)
            }
            else -> {
                speaking = true
                frames.addAll(pre)
                pre.clear()
                frames.add(frame)
                quiet = if (frame.rms > threshold) 0 else quiet + 1
            }
        }
        return paused || (!voice && segmentFull)
    }

    fun takeSegment(): FloatArray = snapshot().also { frames.clear() }

    fun snapshot(): FloatArray {
        val first = frames.indexOfFirst { it.rms > threshold * 0.55 }
        if (first < 0) return floatArrayOf()
        val start = maxOf(0, first - 3)
        val end = minOf(frames.size, frames.indexOfLast { it.rms > threshold * 0.55 } + 4)
        val audio = FloatArray((end - start) * 1600)
        for (i in start until end) frames[i].audio.copyInto(audio, (i - start) * 1600)
        val rms = sqrt(audio.sumOf { it.toDouble() * it } / audio.size)
        if (rms > 1e-4) for (i in audio.indices) audio[i] = (audio[i] * 0.08 / rms).coerceIn(-0.98, 0.98).toFloat()
        return audio
    }
}
