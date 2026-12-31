package com.openmausbot.companion.ui

import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.forTask
import com.openmausbot.companion.core.desktopViewerTarget

object ComputerPolicy {
    const val IDLE_EXPLANATION = "This bot's computer is only captured while it is working."
    fun supportsDesktop(bot: Bot): Boolean =
        bot.forTask(bot.threadId)?.desktopViewerTarget != null

    /**
     * Busy is the difference between "the picture is a moment old" and "the
     * picture is however it was left" — worth saying, because a still frame looks
     * identical either way.
     */
    fun statusLabel(bot: Bot): String = if (bot.busy == true) "Preview" else "Idle"

    fun waitingHeadline(bot: Bot): String =
        if (bot.busy == true) "Waiting for a frame…" else "Nothing to show yet"

    /** An idle bot is not being screenshotted at all, so say so. */
    fun explainsIdle(bot: Bot): Boolean = bot.busy != true
}

/**
 * One screen watcher, acquired and released exactly once.
 *
 * Frames are hundreds of kilobytes of base64 each, so `Session` only asks for
 * them while something is watching, and it counts watchers to decide. A count
 * that drifts is the failure mode: one leaked increment leaves the stream pulling
 * screenshots forever, and one extra decrement turns them off under a screen that
 * is still open. Backgrounding does not touch the count — `Session.disconnect`
 * stops the stream and the reconnect resumes with screens still on, which is what
 * iOS does too, since `onDisappear` does not fire on a phone going to sleep.
 */
internal class ScreenWatch(
    private val start: (String) -> Unit,
    private val stop: (String) -> Unit,
) {
    private var watching: String? = null

    /** Watch [botId], releasing any bot already being watched. */
    fun watch(botId: String) {
        if (watching == botId) return
        release()
        watching = botId
        start(botId)
    }

    /** Idempotent: a second call releases nothing a second time. */
    fun release() {
        val current = watching ?: return
        watching = null
        stop(current)
    }
}
