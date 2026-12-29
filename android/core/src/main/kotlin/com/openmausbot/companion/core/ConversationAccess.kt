package com.openmausbot.companion.core

import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private val key = Regex("[a-zA-Z0-9_-]{1,128}")
private val revisionId = Regex("(?i)[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
private val invalidCharacters = Regex("[\\u0000\\p{Cs}]")
private fun invalid(): Nothing = throw APIError.Transport("Unable to verify conversation data.")

@Serializable
internal class DocumentResponse(
    val text: String,
    val revision: String?,
    val linked: Boolean = false,
    val deviceNoteAvailable: Boolean = false,
) {
    fun checked(): DocumentResponse {
        if (!SavedDocument.valid(text) || (revision == null && text.isNotEmpty()) ||
            (revision != null && !revisionId.matches(revision)) || (deviceNoteAvailable && !linked)
        ) invalid()
        return this
    }

    fun verifySave(previous: String?, expected: String) {
        if (text != expected || revision == null || revision == previous) invalid()
    }
}

class ConversationAccess internal constructor(
    private val client: CompanionClient,
    private val scope: CoroutineScope,
    val target: ChatTarget,
    private val selection: ModelSelection?,
    internal val currentQuote: (Message) -> Boolean = { false },
    private val current: () -> Boolean,
) {
    private val owner = client.connection.pairedWithServer && "admin" in client.connection.serverScopes.orEmpty()
    val canEditDocument = owner
    val canAsk = target is ChatTarget.Bot && selection != null

    private suspend fun <T> request(block: suspend CompanionClient.() -> T): T {
        currentCoroutineContext().ensureActive()
        if (!current()) throw APIError.Status(403)
        val result = client.block()
        currentCoroutineContext().ensureActive()
        if (!current()) throw APIError.Status(403)
        return result
    }

    suspend fun read(): SavedDocument = SavedDocument(this, document())

    internal suspend fun document(body: JsonObject? = null, device: Boolean = false): DocumentResponse {
        require(owner && (!device || target is ChatTarget.Bot))
        return request { conversationDocument(target, body, device) }.checked()
    }

    suspend fun sideChat(): SideConversation {
        require(selection != null && target is ChatTarget.Bot)
        val service = request { sideService(target) }
        if (!revisionId.matches(service.engine) || service.threadId != target.threadId ||
            service.model.isBlank() || service.instanceId.isBlank() ||
            service.model != selection.model || service.instanceId != selection.instanceId
        ) invalid()
        return SideConversation(this, service)
    }

    internal suspend fun submit(body: JsonObject): SideResponse {
        require(target is ChatTarget.Bot && canAsk)
        return request { sideRequest(target, body) }
    }

    internal fun drop(sideId: String) {
        require(target is ChatTarget.Bot && revisionId.matches(sideId))
        scope.launch {
            try {
                request { deleteSide(target, sideId) }
            } catch (_: APIError) {
                // The server drops a disconnected side conversation after one hour of inactivity.
            }
        }
    }

    internal companion object {
        fun valid(chat: Chat): Boolean = key.matches(chat.id) && key.matches(chat.threadId) && when (chat) {
            is Chat.BotChat -> chat.bot.hidden != true && chat.bot.tasks.orEmpty().any {
                it.threadId == chat.threadId && !it.isArchived && it.routineRunId == null
            }
            is Chat.RoomChat -> chat.supportsTasks && chat.room.tasks.orEmpty().any { it.threadId == chat.threadId }
        }
    }
}

class SavedDocument internal constructor(
    private val access: ConversationAccess,
    private val saved: DocumentResponse,
) {
    val text get() = saved.text
    val linked get() = saved.linked
    val hasDeviceNote get() = linked && saved.deviceNoteAvailable
    val isPlan get() = access.target is ChatTarget.Room

    private suspend fun checkRevision() {
        val latest = access.document()
        if (latest.linked != saved.linked || latest.revision != saved.revision || latest.text != saved.text) {
            throw APIError.Status(409)
        }
    }

    suspend fun save(draft: String) {
        require(draft != text && valid(draft))
        if (!isPlan && saved.revision == null) checkRevision()
        val result = access.document(buildJsonObject {
            if (saved.revision == null) put("revision", JsonNull) else put("revision", saved.revision)
            put("text", draft)
        })
        result.verifySave(saved.revision, draft)
    }

    suspend fun previewDeviceNote(): DeviceNote {
        require(hasDeviceNote)
        val previous = access.document(device = true)
        return DeviceNote(previous.text, previous.revision ?: invalid())
    }

    inner class DeviceNote internal constructor(val previousText: String, private val revision: String) {
        val canCopy get() = saved.revision == null

        suspend fun copyToLinkedDevices(confirmed: Boolean) {
            require(confirmed && canCopy)
            val result = access.document(buildJsonObject {
                put("revision", revision)
                put("confirmed", true)
            }, device = true)
            result.verifySave(revision, previousText)
        }
    }

    suspend fun askOnce(question: String, confirmed: Boolean): String {
        require(!isPlan && confirmed && text.isNotBlank() && SideConversation.valid(question))
        val chat = access.sideChat()
        checkRevision()
        return chat.askOnce(text, question)
    }

    companion object {
        const val LIMIT = 16_000
        fun valid(text: String) = text.length <= LIMIT && !invalidCharacters.containsMatchIn(text)
    }
}

@Serializable
internal class SideService(val engine: String, val instanceId: String, val model: String, val threadId: String)

@Serializable
internal class SideResponse(val text: String? = null, val sideId: String? = null, val threadId: String? = null) {
    fun answer(): String = text?.takeIf {
        threadId == null && it.isNotBlank() && it.length <= 20_000 && !invalidCharacters.containsMatchIn(it)
    } ?: invalid()
}

class SideConversation internal constructor(
    private val access: ConversationAccess,
    private val service: SideService,
) {
    private val busy = AtomicBoolean()
    private var id: String? = null
    private var pairs = 0
    private var ended = false
    val canAsk get() = !ended && pairs < MAX_PAIRS
    val canSave get() = !ended && id != null

    private suspend fun <T> perform(block: suspend () -> T): T {
        require(!ended && busy.compareAndSet(false, true))
        try {
            val result = block()
            currentCoroutineContext().ensureActive()
            return result
        } catch (failure: Throwable) {
            close()
            throw failure
        } finally {
            busy.set(false)
        }
    }

    private suspend fun send(action: String, question: String? = null, note: String? = null, quote: Message? = null) =
        access.submit(buildJsonObject {
            put("action", action)
            put("engine", service.engine)
            put("instanceId", service.instanceId)
            put("model", service.model)
            if (question != null) put("text", question.trim())
            if (quote != null) put("quoteId", quote.id)
            if (note == null) {
                put("pairs", pairs)
                id?.let { put("sideId", it) }
            } else put("note", note)
        })

    internal suspend fun askOnce(note: String, question: String) = perform {
        require(pairs == 0 && valid(question))
        ended = true
        val response = send("note", question, note)
        if (response.sideId != null) invalid()
        response.answer()
    }

    suspend fun ask(question: String, quote: Message? = null) = perform {
        require(canAsk && valid(question))
        if (quote != null && (!canQuote(quote) || !access.currentQuote(quote))) throw APIError.Status(409)
        val response = send("ask", question, quote = quote)
        val next = response.sideId ?: invalid()
        if (ended || !revisionId.matches(next) || (id != null && next != id)) invalid()
        id = next
        pairs++
        response.answer()
    }

    suspend fun save() = perform {
        require(canSave)
        val response = send("save")
        if (response.text != null || response.sideId != null || response.threadId == access.target.threadId ||
            response.threadId == null || !revisionId.matches(response.threadId)
        ) invalid()
        ended = true
        id = null
    }

    fun close() {
        ended = true
        id?.let { access.drop(it) }
        id = null
    }

    companion object {
        const val MAX_PAIRS = 20
        const val LIMIT = 4000
        const val IDLE_MS = 60 * 60_000L
        fun canQuote(message: Message): Boolean = message.kind == Message.Kind.TEXT &&
            revisionId.matches(message.id) && valid(message.text.orEmpty()) &&
            message.queued != true && message.requestPending != true && message.requestCancelled != true &&
            message.setupRequest != true && message.webhookContent == null && message.webhookPost != true &&
            message.relayed != true && message.aside != true && message.automation == null &&
            message.relay == null && message.peerAsk == null && message.fromApp == null &&
            message.reaction == null && !message.text.orEmpty().contains(privateMarkup)

        fun valid(question: String) = question.isNotBlank() && question.length <= LIMIT &&
            !invalidCharacters.containsMatchIn(question)
    }
}
