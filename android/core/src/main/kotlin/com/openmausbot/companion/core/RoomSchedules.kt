package com.openmausbot.companion.core

import java.util.UUID
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import kotlinx.serialization.json.put

private const val MAX_AT = 8_640_000_000_000_000L
private val roomKey = Regex("[a-zA-Z0-9_-]{1,128}")
private val mentionContinuation = Regex("[\\p{L}\\p{N}\\p{M}_]")
private val opening = "(*_~[{<'\"‘“〈《「『【（"
private fun String.mentionBoundary(at: Int): Boolean {
    if (at == 0) return true
    val before = getOrNull(at - 1) ?: return false
    return before.isWhitespace() || before in opening || before == '\uFEFF'
}
private fun uuid(id: String) = runCatching { UUID.fromString(id).toString().equals(id, ignoreCase = true) }.getOrDefault(false)
private fun validText(text: String) = text.length in 1..20_000 && text.isNotBlank() && '\u0000' !in text
private fun validIds(ids: List<String>) = ids.size in 1..256 && ids.distinct().size == ids.size && ids.all(roomKey::matches)
private fun invalidSchedules(): Nothing = throw APIError.Transport("Unable to verify the room schedule.")

@Serializable
internal class RoomScheduleStatus(val review: Boolean)

@Serializable
class RoomSchedule(
    val id: String,
    val revision: String,
    val text: String,
    val at: Long,
    val memberIds: List<String>,
    val responderIds: List<String>,
    val status: String,
    val readOnly: Boolean = false,
) {
    val canConfirm get() = !readOnly && status == "review"
    val uncertain get() = status == "uncertain"

    internal fun valid() = uuid(id) && uuid(revision) && validText(text) && at in 1..MAX_AT &&
        validIds(memberIds) && validIds(responderIds) && memberIds.containsAll(responderIds) &&
        status in setOf("pending", "review", "uncertain")
}

@Serializable
internal class RoomScheduleResponse(val schedules: List<RoomSchedule>) {
    fun checked(): List<RoomSchedule> {
        if (schedules.size > 128 || schedules.distinctBy { it.id }.size != schedules.size ||
            schedules.any { !it.valid() }
        ) invalidSchedules()
        return schedules
    }
}

@ConsistentCopyVisibility
data class RoomAudience private constructor(
    val target: ChatTarget.Room,
    val roomName: String,
    val threadTitle: String,
    val members: List<Member>,
    val closed: Boolean,
    private val rule: GroupResponder,
) {
    data class Member(val id: String, val name: String, val held: Boolean)

    fun responders(text: String): List<Member> {
        if (closed || !validText(text)) return emptyList()
        for (at in text.indices) {
            if (text[at] == '@' && text.mentionBoundary(at) && text.startsWith("@everyone", at, ignoreCase = true) &&
                !mentionContinuation.matchesAt(text, at + "@everyone".length)
            ) return members
        }
        val lower = text.lowercase()
        val candidates = members.sortedByDescending { it.name.length }.map { it to it.name.lowercase() }
        val mentioned = linkedSetOf<Member>()
        for (at in lower.indices) {
            if (lower[at] != '@' || !text.mentionBoundary(at)) continue
            candidates.firstOrNull { (_, name) ->
                lower.startsWith(name, at + 1) && !mentionContinuation.matchesAt(lower, at + 1 + name.length)
            }?.let { mentioned.add(it.first) }
        }
        if (mentioned.isNotEmpty()) return mentioned.toList()
        return when (rule.kind) {
            "everyone" -> members
            "member" -> members.filter { it.id == rule.botId }
            else -> emptyList()
        }
    }

    fun eligible(text: String, review: RoomSchedule?): Boolean {
        val responders = responders(text)
        return responders.isNotEmpty() && responders.none { it.held } && (review == null ||
            (review.canConfirm && review.text == text && review.responderIds == responders.map { it.id }))
    }

    companion object {
        fun from(room: Room, bots: List<Bot>): RoomAudience? {
            if (room.dm == true || !roomKey.matches(room.id) || !roomKey.matches(room.threadId) ||
                !validIds(room.memberIds)
            ) return null
            val task = room.tasks?.firstOrNull { it.threadId == room.threadId } ?: return null
            val known = bots.associateBy { it.id }
            val members = room.memberIds.map { id ->
                val bot = known[id]?.takeIf { it.hidden != true && it.name.isNotBlank() } ?: return null
                Member(id, bot.name, room.holds?.containsKey(id) == true)
            }
            return RoomAudience(
                ChatTarget.Room(room.id, room.threadId), room.name, task.title, members,
                task.closedAt != null, room.defaultResponder,
            )
        }
    }
}

class RoomSchedules private constructor(
    private val client: CompanionClient,
    val audience: RoomAudience,
    private val current: () -> Boolean,
    val needsReview: Boolean,
    val rows: List<RoomSchedule>?,
) {
    suspend fun list() = request(buildJsonObject { put("action", "list") })

    suspend fun cancel(row: RoomSchedule): RoomSchedules {
        require(!row.readOnly && rows?.contains(row) == true)
        val result = request(buildJsonObject {
            put("action", "cancel")
            put("id", row.id)
            put("revision", row.revision)
        })
        if (result.rows.orEmpty().any { it.id == row.id }) invalidSchedules()
        return result
    }

    suspend fun schedule(
        id: String,
        text: String,
        at: Long,
        confirmed: Boolean,
        review: RoomSchedule? = null,
    ): RoomSchedules {
        val content = text.trim()
        val previous = rows?.firstOrNull { it.id == id }
        require(rows != null && uuid(id) && confirmed && at > System.currentTimeMillis() && at <= MAX_AT)
        require(previous === review && audience.eligible(content, review))
        val members = audience.members.map { it.id }
        val responders = audience.responders(content).map { it.id }
        val result = request(buildJsonObject {
            put("action", if (review == null) "schedule" else "confirm")
            if (review != null) put("revision", review.revision)
            put("id", id)
            put("at", at)
            put("text", content)
            put("memberIds", CompanionJson.encodeToJsonElement(members))
            put("responderIds", CompanionJson.encodeToJsonElement(responders))
            put("confirmed", true)
        })
        val saved = result.rows?.singleOrNull { it.id == id } ?: invalidSchedules()
        if (saved.readOnly || saved.status != "pending" || saved.at != at || saved.text != content ||
            saved.memberIds != members || saved.responderIds != responders || saved.revision == review?.revision
        ) invalidSchedules()
        return result
    }

    private suspend fun request(body: JsonObject): RoomSchedules {
        checkCurrent()
        val items = client.roomScheduleList(audience.target, body)
        checkCurrent()
        return RoomSchedules(client, audience, current, items.any { it.status != "pending" }, items)
    }

    private suspend fun checkCurrent() {
        currentCoroutineContext().ensureActive()
        if (!current()) throw APIError.Status(409)
    }

    internal companion object {
        suspend fun open(client: CompanionClient, audience: RoomAudience, current: () -> Boolean): RoomSchedules? {
            if (!current()) return null
            val review = try {
                client.roomScheduleStatus(audience.target)
            } catch (_: APIError) {
                return null
            }
            currentCoroutineContext().ensureActive()
            return if (current()) RoomSchedules(client, audience, current, review, null) else null
        }
    }
}
