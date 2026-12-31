package com.openmausbot.companion.core

import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable

enum class ExecutionLimit(val minutes: IntRange) {
    ACTIVE(5..240),
    QUEUE(1..10_080),
    APPROVAL(1..240),
    GRACE(1..60),
    DISCONNECT(1..60),
    RETENTION(1..1_440);

    fun accepts(text: String, inherit: Boolean): Boolean =
        if (text.isEmpty()) inherit else text.all { it in '0'..'9' } && text.toIntOrNull()?.let { it in minutes } == true
}

@Serializable
data class ExecutionPolicy(
    val paused: Boolean,
    val agyEnabled: Boolean,
    val executionMinutes: Int,
    val queueMinutes: Int,
    val approvalMinutes: Int,
    val graceMinutes: Int,
    val disconnectMinutes: Int,
    val retentionMinutes: Int,
) {
    operator fun get(limit: ExecutionLimit): Int = when (limit) {
        ExecutionLimit.ACTIVE -> executionMinutes
        ExecutionLimit.QUEUE -> queueMinutes
        ExecutionLimit.APPROVAL -> approvalMinutes
        ExecutionLimit.GRACE -> graceMinutes
        ExecutionLimit.DISCONNECT -> disconnectMinutes
        ExecutionLimit.RETENTION -> retentionMinutes
    }

    val valid: Boolean get() = ExecutionLimit.entries.all { this[it] in it.minutes }
}

@Serializable
data class RoutineExecution(
    val queueMinutes: Int? = null,
    val approvalMinutes: Int? = null,
    val graceMinutes: Int? = null,
    val retentionMinutes: Int? = null,
) {
    operator fun get(limit: ExecutionLimit): Int? = when (limit) {
        ExecutionLimit.QUEUE -> queueMinutes
        ExecutionLimit.APPROVAL -> approvalMinutes
        ExecutionLimit.GRACE -> graceMinutes
        ExecutionLimit.RETENTION -> retentionMinutes
        ExecutionLimit.ACTIVE, ExecutionLimit.DISCONNECT -> null
    }

    val valid: Boolean get() = fields.all { field -> this[field]?.let { it in field.minutes } != false }

    companion object {
        val fields = listOf(ExecutionLimit.QUEUE, ExecutionLimit.APPROVAL, ExecutionLimit.GRACE, ExecutionLimit.RETENTION)
    }
}

@Serializable
data class LaptopStatus(val state: String, val active: Int)

private val linkId = Regex("[a-zA-Z0-9_-]{1,128}")
private val desktopTool = Regex("[a-zA-Z0-9_.-]{1,80}")

@Serializable
data class DesktopAction(
    val operation: String,
    val tool: String,
    val authorizedAt: Long,
    val result: String,
) {
    internal val valid: Boolean get() = linkId.matches(operation) && desktopTool.matches(tool) &&
        authorizedAt in 0..8_640_000_000_000_000L && result in setOf("unverified", "completed", "failed")
}

internal fun List<DesktopAction>.validFor(kind: String, executor: String, started: Long?): Boolean =
    isEmpty() || (kind == "turn" && executor == "laptop" && started != null &&
        size <= 5 && all { it.valid } && distinctBy { it.operation }.size == size)

@Serializable
data class ExecutionStep(
    val id: String,
    val kind: String,
    val executor: String,
    val state: String,
    val started: Long? = null,
    val deadline: Long? = null,
    val threadId: String? = null,
    val runId: String? = null,
    val teamReview: Boolean = false,
    val recoverableTurn: Boolean = false,
    val desktopActions: List<DesktopAction> = emptyList(),
) {
    fun activity(state: CompanionState): ExecutionActivity {
        val direct = threadId?.let { id -> state.bots.firstNotNullOfOrNull { bot ->
            if (bot.hidden == true) null else bot.tasks?.firstOrNull { it.threadId == id && it.routineRunId == null }
                ?.let { bot.name to it.displayTitle }
        } }
        val room = threadId?.let { id -> state.rooms.firstNotNullOfOrNull { room ->
            room.tasks?.firstOrNull { it.threadId == id }?.let { room.name to it.displayTitle }
        } }
        val name = runId?.let { id ->
            state.messages.values.asSequence().flatten().mapNotNull { it.routineRun }
                .firstOrNull { it.runId == id }?.routineName?.takeIf { it.isNotBlank() }
        }
        return ExecutionActivity(direct ?: room, name)
    }

    internal val valid: Boolean get() = ExecutionStatus.stepId.matches(id) &&
        listOfNotNull(threadId, runId).all { linkId.matches(it) } &&
        listOfNotNull(started, deadline).all { it in 0..8_640_000_000_000_000L } &&
        (!(teamReview || recoverableTurn) || (kind == "turn" && state == "uncertain" && started != null)) &&
        desktopActions.validFor(kind, executor, started)
}

data class ExecutionActivity(val conversation: Pair<String, String>?, val routineName: String?)

@Serializable
data class ExecutionStatus(
    val revision: Long,
    val policy: ExecutionPolicy,
    val primary: String,
    val queued: Int,
    val active: Boolean,
    val uncertain: List<String>,
    val laptop: LaptopStatus? = null,
    val steps: List<ExecutionStep> = emptyList(),
) {
    internal fun checked(): ExecutionStatus {
        if (revision < 1 || queued < 0 || !policy.valid || uncertain.any { !stepId.matches(it) } ||
            (laptop != null && laptop.active < 0) || steps.distinctBy { it.id }.size != steps.size ||
            steps.any { !it.valid || (it.state == "uncertain") != (it.id in uncertain) }
        ) {
            throw APIError.Transport("Invalid server execution status.")
        }
        return this
    }

    internal companion object {
        val stepId = Regex("[A-Za-z0-9_-]{1,80}")
    }
}

internal suspend fun CompanionClient.executionIfAvailable(
    current: () -> Boolean,
    config: ConfigStatus? = null,
): ExecutionStatus? = try {
    if (!connection.pairedWithServer || "admin" !in connection.serverScopes.orEmpty() || !current()) null
    else if ((config ?: this.config()).serverExecution && current()) executionStatus().takeIf { current() }
    else null
} catch (error: APIError) {
    null
}

class ExecutionControl internal constructor(
    private val client: CompanionClient,
    val status: ExecutionStatus,
    private val current: () -> Boolean,
) {
    suspend fun ownerDevices(): OwnerDevices = OwnerDevices(this, checked { ownerDeviceStatus() })

    suspend fun history(): ExecutionHistory = ExecutionHistory(this, checked { executionHistory() })

    suspend fun refresh(): ExecutionControl = request { executionStatus() }

    suspend fun save(policy: ExecutionPolicy): ExecutionControl =
        request { updateExecution(status.revision, policy) }.withLinks()

    suspend fun reconcile(id: String, confirmedStopped: Boolean, skip: Boolean = false, remainingWork: String? = null): ExecutionControl {
        require(id in status.uncertain && confirmedStopped)
        require(!skip || status.steps.any { it.id == id && it.teamReview })
        val note = remainingWork?.trim()
        require(note == null || (!skip && note.length in 1..2000 && '\u0000' !in note &&
            status.steps.any { it.id == id && it.recoverableTurn }))
        return request { reconcileExecution(id, confirmedStopped, skip, note) }.withLinks()
    }

    private suspend fun withLinks(): ExecutionControl {
        if (status.steps.isEmpty()) return this
        return try {
            refresh()
        } catch (failure: APIError) {
            if (!current() || (failure as? APIError.Status)?.code in listOf(401, 403)) throw failure
            this
        }
    }

    private suspend fun request(block: suspend CompanionClient.() -> ExecutionStatus): ExecutionControl =
        ExecutionControl(client, checked(block), current)

    internal suspend fun <T> checked(block: suspend CompanionClient.() -> T): T {
        currentCoroutineContext().ensureActive()
        if (!current()) throw APIError.Status(403)
        val next = client.block()
        currentCoroutineContext().ensureActive()
        if (!current()) throw APIError.Status(403)
        return next
    }
}
