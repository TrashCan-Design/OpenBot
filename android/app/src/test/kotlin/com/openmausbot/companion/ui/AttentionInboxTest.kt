package com.openmausbot.companion.ui

import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.BotTask
import com.openmausbot.companion.core.ChatTarget
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.CompanionState
import com.openmausbot.companion.core.GroupResponder
import com.openmausbot.companion.core.Room
import com.openmausbot.companion.core.RoomHeldMessage
import com.openmausbot.companion.core.RoomQueueEntry
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.QueuedSend
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The Needs attention section: the cross-bot rules of SidebarBotActivity. */
class AttentionInboxTest {
    private fun task(id: String, activity: String? = null, busy: Boolean? = null, unread: Boolean? = null, routineRunId: String? = null) =
        BotTask(id, id, 0.0, activity = activity, busy = busy, unread = unread, routineRunId = routineRunId)

    private fun bot(
        id: String,
        tasks: List<BotTask>?,
        name: String = id.replaceFirstChar { it.uppercase() },
        hidden: Boolean = false,
        busy: Boolean? = null,
        activity: String? = null,
        unread: Boolean = false,
    ) = Bot(
        id, "$id-t", name, "Role", "", true, "blue", unread,
        ModelSelection("default", "default"), 0.0,
        hidden = hidden, busy = busy, activity = activity, tasks = tasks,
    )

    @Test
    fun idleQuietThreadsNeverEnter() {
        val state = CompanionState(bots = listOf(bot("scout", listOf(task("a"), task("b", busy = false)))))
        assertTrue(state.crossBotAttention().isEmpty())
    }

    @Test
    fun hiddenBotsAndTheExcludedBotStayOut() {
        val state = CompanionState(bots = listOf(
            bot("hidden", listOf(task("a", unread = true)), hidden = true),
            bot("here", listOf(task("b", unread = true))),
            bot("away", listOf(task("c", unread = true))),
        ))
        val entries = state.crossBotAttention(exceptBotId = "here")
        assertEquals(listOf("away-c"), entries.map { "${it.botId}-${it.task.threadId}" })
    }

    @Test
    fun theWholeFleetOrdersTogetherSoNoUnreadOutranksAWait() {
        // Flatten first, then order once: Scout's unread reply must not
        // outrank Pepper's waiting approval just because Scout is earlier.
        val state = CompanionState(bots = listOf(
            bot("scout", listOf(task("scout-read", unread = true), task("scout-wait", activity = "waiting-on-you"))),
            bot("pepper", listOf(task("pepper-wait", activity = "waiting-on-you"))),
        ))
        assertEquals(
            listOf("scout-wait", "pepper-wait", "scout-read"),
            state.crossBotAttention().map { it.task.threadId },
        )
    }

    @Test
    fun routineRunsStayOutButALegacyBotAggregateStillCounts() {
        val state = CompanionState(bots = listOf(
            bot("modern", listOf(task("internal", busy = true, routineRunId = "run-1"), task("idle"))),
            bot("legacy", null as List<BotTask>?, busy = true),
        ))
        assertEquals(listOf("legacy-t"), state.crossBotAttention().map { it.task.threadId })
    }

    @Test
    fun aQueuedSendIsAttentionAndNamesItsStatus() {
        val state = CompanionState(
            bots = listOf(bot("scout", listOf(task("drafting")))),
            pendingQueued = mapOf("drafting" to listOf(QueuedSend("q1", "and add tests"))),
        )
        val entry = state.crossBotAttention().single()
        assertTrue(entry.queued)
        assertEquals("Queued", entry.statusLine())
    }

    @Test
    fun statusWordsFollowTheAttentionOrder() {
        assertEquals("Waiting on you", AttentionEntry("b", "Bot", task("w", activity = "waiting-on-you"), false).statusLine())
        assertEquals("Working", AttentionEntry("b", "Bot", task("w", busy = true), false).statusLine())
        assertEquals("Working", AttentionEntry("b", "Bot", task("w", activity = "working"), false).statusLine())
        assertEquals("Unread", AttentionEntry("b", "Bot", task("w", unread = true), false).statusLine())
    }

    @Test
    fun delegationOnBothWireVersionsStaysOutOfCompletedWork() {
        for (flag in listOf("waitingOnTeammate", "waitingForTeammates")) {
            val task = CompanionJson.decodeFromString<BotTask>(
                """{"threadId":"job","title":"Job","createdAt":1,"updatedAt":5,"$flag":true}""",
            )
            val state = CompanionState(bots = listOf(bot("a", listOf(task))))
            assertEquals("Waiting on teammate", state.crossBotAttention().single().statusLine())
            assertTrue(state.completedThreads().isEmpty())
        }
    }

    @Test
    fun completedHistoryIncludesReadRoomsAndOmitsPendingOrHiddenWork() {
        val done = task("done").copy(updatedAt = 50.0, closedAt = 100.0)
        val room = Room(
            "team", "thread", "Team", listOf("a"), GroupResponder("auto"), "", false, 1.0,
            tasks = listOf(done, task("thread"), done.copy(threadId = "held"), done.copy(threadId = "queued"),
                done.copy(threadId = "busy", working = true), done.copy(threadId = "sending")),
            queue = listOf(RoomQueueEntry("a", "queued", "running", 1, 1)),
            heldMessages = mapOf("a" to listOf(RoomHeldMessage("held"))),
        )
        val direct = task("direct").copy(updatedAt = 40.0)
        val state = CompanionState(
            rooms = listOf(room, room.copy(id = "dm", dm = true), room.copy(id = "new", unread = true)),
            bots = listOf(
                bot("worker", listOf(direct, direct.copy(threadId = "open", openAsks = 1),
                    direct.copy(threadId = "archived", archivedAt = 0.0), direct.copy(threadId = "run", routineRunId = "r"))),
                bot("private", listOf(direct), hidden = true),
            ),
            pendingQueued = mapOf("sending" to listOf(QueuedSend("q", "Pending"))),
        )
        assertEquals(
            listOf(ChatTarget.Room("team", "done"), ChatTarget.Bot("worker", "direct")),
            state.completedThreads().map { it.target },
        )
    }
}
