package com.openmausbot.companion.core

import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal val agyKey = Regex("[a-f0-9]{64}")
private val uuid = Regex("(?i)[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
private val invalidFilename = Regex("""[/\\:\p{Cc}\p{Cf}\p{Cs}]""")
internal val privateMarkup = Regex("""<attached-(?:image|file)\b|<!--omb-citation-""", RegexOption.IGNORE_CASE)
private val invalidQuestion = Regex("""[\p{Cc}\p{Cs}&&[^\t\r\n]]""")

val Bot.allowsAgyChat: Boolean
    get() {
        val task = tasks?.firstOrNull { it.threadId == threadId } ?: return false
        return hidden != true && !task.isClosed && !task.isArchived && task.routineRunId == null
    }

val Message.canAskAgy: Boolean
    get() = role == Message.Role.USER && kind == Message.Kind.TEXT && uuid.matches(id) &&
        via != "api" && queued != true && steered != true && setupRequest != true &&
        requestPending != true && requestCancelled != true && aside != true && webhookPost != true && relayed != true &&
        automation == null && peerAsk == null && relay == null && fromApp == null &&
        reaction == null && webhookContent == null

internal enum class AgyAction(val path: String) { CANCEL("cancel"), RECOVER("recover") }

@Serializable
internal class AgyResponse(
    val status: String? = null,
    val id: String? = null,
    val revision: String? = null,
    val text: String? = null,
    val files: List<String>? = null,
    val canAsk: Boolean = false,
    val pending: Boolean? = null,
    val stopping: Boolean? = null,
    val recoverable: Boolean = false,
    val code: String? = null,
) {
    private fun invalid(): Nothing = throw APIError.Transport("Unable to verify the AGY response.")

    fun receipt(expectedId: String? = null): String =
        id?.takeIf { agyKey.matches(it) && (expectedId == null || it == expectedId) } ?: invalid()

    fun inspect(source: AgySource): AgyView {
        if (status != "ready") return job(source, receipt())
        if (id != null || revision == null || !agyKey.matches(revision) ||
            text == null || text.toByteArray().size > 65536 || '\u0000' in text || privateMarkup.containsMatchIn(text) ||
            files == null || files.size > 50 || (files.isEmpty() && text.isBlank()) ||
            files.any { it.isBlank() || it == "." || it == ".." || it.toByteArray().size > 255 || invalidFilename.containsMatchIn(it) }
        ) invalid()
        return AgyReview(source, revision, text, files, canAsk)
    }

    fun job(source: AgySource, expectedId: String): AgyJob {
        val id = receipt(expectedId)
        val phase = AgyPhase.entries.firstOrNull { it.name.lowercase() == status } ?: invalid()
        if (pending == null || stopping == null || (!pending && (stopping || recoverable || phase.inProgress))) invalid()
        return AgyJob(source, id, phase, pending, stopping, recoverable, code == "auth_required")
    }
}

class AgyChat private constructor(
    private val client: CompanionClient,
    private val target: ChatTarget.Bot,
    private val current: (String?) -> Boolean,
) {
    suspend fun inspect(message: Message): AgyView {
        require(message.canAskAgy)
        val source = AgySource(client, target, message.id) { current(message.id) }
        return source.send().inspect(source)
    }

    internal companion object {
        suspend fun open(client: CompanionClient, target: ChatTarget.Bot, current: (String?) -> Boolean): AgyChat? {
            if (!client.connection.pairedWithServer || "admin" !in client.connection.serverScopes.orEmpty() ||
                !uuid.matches(target.botId) || !uuid.matches(target.threadId) || !current(null)
            ) return null
            val enabled = try {
                client.config().agySummary
            } catch (_: APIError) {
                return null
            }
            currentCoroutineContext().ensureActive()
            return if (enabled && current(null)) AgyChat(client, target, current) else null
        }
    }
}

internal class AgySource(
    private val client: CompanionClient,
    private val target: ChatTarget.Bot,
    private val requestId: String,
    private val current: () -> Boolean,
) {
    private suspend fun checkCurrent() {
        currentCoroutineContext().ensureActive()
        if (!current()) throw APIError.Status(403)
    }

    suspend fun send(
        revision: String? = null,
        shareAttachments: Boolean = false,
        question: String? = null,
    ): AgyResponse {
        checkCurrent()
        val response = client.agy(buildJsonObject {
            put("action", when {
                revision == null -> "inspect"
                question == null -> "summarize"
                else -> "ask"
            })
            put("botId", target.botId)
            put("threadId", target.threadId)
            put("requestId", requestId)
            if (revision != null) {
                put("revision", revision)
                put("confirmed", true)
                put("shareAttachments", shareAttachments)
                if (question != null) put("question", question)
            }
        })
        checkCurrent()
        return response
    }

    suspend fun job(id: String, action: AgyAction? = null): AgyJob {
        checkCurrent()
        if (action != null) {
            client.agyJob(id, action).receipt(id)
            checkCurrent()
        }
        val status = client.agyJob(id)
        checkCurrent()
        return status.job(this, id)
    }
}

sealed interface AgyView

class AgyReview internal constructor(
    private val source: AgySource,
    private val revision: String,
    val text: String,
    val files: List<String>,
    val canAsk: Boolean,
) : AgyView {
    private val used = AtomicBoolean()

    fun validQuestion(question: String): Boolean = question.isEmpty() ||
        (canAsk && question.isNotBlank() && question.length <= QUESTION_LIMIT &&
            !invalidQuestion.containsMatchIn(question) && !privateMarkup.containsMatchIn(question))

    fun canSubmit(shareAttachments: Boolean, question: String): Boolean =
        (if (shareAttachments) files.isNotEmpty() else text.isNotBlank()) && validQuestion(question) && !used.get()

    suspend fun submit(confirmed: Boolean, shareAttachments: Boolean, question: String = ""): AgyJob {
        require(confirmed && canSubmit(shareAttachments, question) && used.compareAndSet(false, true))
        val id = source.send(revision, shareAttachments, question.ifEmpty { null }).receipt()
        return source.job(id)
    }

    companion object {
        const val QUESTION_LIMIT = 2000
    }
}

enum class AgyPhase(internal val inProgress: Boolean = false) {
    QUEUED(true), RESERVED(true), STAGED(true), RUNNING(true), STOPPING(true), IMPORTED(true),
    COMPLETED, PARTIAL, CANCELLED, FAILED, UNCERTAIN, EXPIRED,
}

class AgyJob internal constructor(
    private val source: AgySource,
    private val id: String,
    val phase: AgyPhase,
    val pending: Boolean,
    val stopping: Boolean,
    val recoverable: Boolean,
    val needsSignIn: Boolean,
) : AgyView {
    val canCancel: Boolean get() = pending && !stopping && phase !in setOf(
        AgyPhase.STOPPING, AgyPhase.COMPLETED, AgyPhase.IMPORTED, AgyPhase.PARTIAL,
    )

    suspend fun refresh(): AgyJob = source.job(id)

    suspend fun cancel(): AgyJob {
        require(canCancel)
        return source.job(id, AgyAction.CANCEL)
    }

    suspend fun recover(): AgyJob {
        require(pending && recoverable)
        return source.job(id, AgyAction.RECOVER)
    }
}
