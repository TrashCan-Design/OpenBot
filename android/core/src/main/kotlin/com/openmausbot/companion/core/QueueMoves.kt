package com.openmausbot.companion.core

import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable

@Serializable
internal class QueuePairs(val threadId: String, val pairs: List<List<String>>)

@Serializable
internal class QueueMoveReceipt(val threadId: String, val ok: Boolean)

class QueueMoves private constructor(
    private val client: CompanionClient,
    private val target: ChatTarget.Bot,
    private val expected: List<String>,
    private val allowed: Set<Int>,
    private val current: () -> Boolean,
) {
    private val used = AtomicBoolean()

    fun canMove(index: Int) = index in allowed && !used.get() && current()

    suspend fun move(index: Int) {
        currentCoroutineContext().ensureActive()
        if (!canMove(index) || !used.compareAndSet(false, true)) throw APIError.Status(409)
        val receipt = client.moveQueued(target, expected, index)
        if (!receipt.ok || receipt.threadId != target.threadId) throw APIError.Status(409)
    }

    internal companion object {
        private val key = Regex("[a-zA-Z0-9_-]{1,128}")

        suspend fun open(
            client: CompanionClient,
            target: ChatTarget.Bot,
            queue: List<QueuedSend>,
            current: () -> Boolean,
        ): QueueMoves? {
            if (!client.connection.pairedWithServer || "admin" !in client.connection.serverScopes.orEmpty() ||
                queue.size < 2 || queue.any { it.steering || !key.matches(it.queueId) } ||
                !key.matches(target.botId) || !key.matches(target.threadId) || !current()
            ) return null
            val expected = queue.map { it.queueId }
            if (expected.distinct().size != expected.size) return null
            val response = client.queuePairs(target)
            currentCoroutineContext().ensureActive()
            if (!current() || response.threadId != target.threadId) return null
            val pairs = response.pairs.toSet()
            val allowed = (0 until expected.lastIndex).filterTo(mutableSetOf()) { index ->
                expected.subList(index, index + 2) in pairs
            }
            return if (allowed.isEmpty()) null else QueueMoves(client, target, expected, allowed, current)
        }
    }
}
