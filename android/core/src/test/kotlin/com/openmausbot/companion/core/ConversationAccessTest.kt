package com.openmausbot.companion.core

import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy

class ConversationAccessTest {
    private val server = MockWebServer()
    private val target = ChatTarget.Bot("bot", "thread")
    private val notes = "/api/bots/bot/tasks/thread/private-notes"
    private val side = "/api/bots/bot/tasks/thread/side-question"
    private val id = UUID.randomUUID().toString()
    private val rev = UUID.randomUUID().toString()
    private val engine = UUID.randomUUID().toString()
    private val selection = """"engine":"$engine","model":"small","instanceId":"local""""
    private val service = """{$selection,"threadId":"thread"}"""
    private val empty = """{"text":"","revision":null}"""
    private val saved = """{"text":"secret","revision":"$rev","linked":true}"""
    private val reply = """{"text":"answer","sideId":"$id"}"""
    private var current = true
    private var selected: Message? = null

    @BeforeTest
    fun start() = server.start()

    @AfterTest
    fun stop() = server.shutdown()

    private fun CoroutineScope.access(owner: Boolean = true, room: Boolean = false): ConversationAccess {
        val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "home", serverScopes = listOf(if (owner) "admin" else "client"),
        )
        return ConversationAccess(
            CompanionClient(connection, "token"), this,
            if (room) ChatTarget.Room("team", "thread") else target,
            if (room) null else ModelSelection("local", "small"),
            currentQuote = { it == selected },
        ) { current }
    }

    private fun enqueue(body: String, code: Int = 200) {
        server.enqueue(MockResponse().setBody("""{"environmentId":"home","label":"Main"}"""))
        server.enqueue(MockResponse().setResponseCode(code).setBody(body))
    }

    private fun take(path: String, method: String = "POST", body: String? = null) {
        val probe = requireNotNull(server.takeRequest(3, TimeUnit.SECONDS))
        assertEquals("/.well-known/openbot/environment", probe.path)
        assertNull(probe.getHeader("Authorization"))
        val request = requireNotNull(server.takeRequest(3, TimeUnit.SECONDS))
        assertEquals("Bearer token", request.getHeader("Authorization"))
        assertEquals(path, request.path)
        assertEquals(method, request.method)
        if (body == null) assertEquals(0L, request.bodySize)
        else assertEquals(CompanionJson.parseToJsonElement(body).jsonObject,
            CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject)
    }

    @Test
    fun plansUseTheRoomRevisionAndRejectStaleEdits() = runBlocking {
        val group = access(room = true)
        assertFalse(group.canAsk)
        val path = "/api/groups/team/plan"
        enqueue(empty)
        val before = group.read()
        take(path)
        assertTrue(before.isPlan)
        assertFailsWith<IllegalArgumentException> { before.save("x".repeat(16001)) }
        assertFailsWith<IllegalArgumentException> { before.save("x\u0000") }
        assertFailsWith<IllegalArgumentException> { before.save("\uD800") }
        enqueue("""{"text":"plan 💡","revision":"$rev"}""")
        before.save("plan 💡")
        take(path, "PUT", """{"revision":null,"text":"plan 💡"}""")
        enqueue("""{"text":"plan 💡","revision":"$rev"}""")
        val latest = group.read()
        take(path)
        enqueue("""{"error":"changed"}""", 409)
        assertEquals(409, assertFailsWith<APIError.Status> { latest.save("update") }.code)
        take(path, "PUT", """{"revision":"$rev","text":"update"}""")
    }

    @Test
    fun linkedNotesCopyOnlyTheInspectedDeviceRevisionIntoAnEmptyDestination() = runBlocking {
        enqueue("""{"text":"","revision":null,"linked":true,"deviceNoteAvailable":true}""")
        val note = access().read()
        take(notes)
        assertTrue(note.linked && note.hasDeviceNote)
        enqueue("""{"text":"earlier","revision":"$rev"}""")
        val old = note.previewDeviceNote()
        take("$notes/device")
        assertEquals("earlier", old.previousText)
        assertFailsWith<IllegalArgumentException> { old.copyToLinkedDevices(false) }
        enqueue("""{"text":"earlier","revision":"$id"}""")
        old.copyToLinkedDevices(true)
        take("$notes/import", body = """{"confirmed":true,"revision":"$rev"}""")
        enqueue("""{"text":"shared","revision":"$id","linked":true,"deviceNoteAvailable":true}""")
        val occupied = access().read()
        take(notes)
        enqueue("""{"text":"earlier","revision":"$rev"}""")
        assertFalse(occupied.previewDeviceNote().canCopy)
        take("$notes/device")
    }

    @Test
    fun changedIdentityOrRevisionNeverSharesOrCopiesTheNote() = runBlocking {
        val access = access()
        enqueue(empty)
        val first = access.read()
        take(notes)
        enqueue("""{"text":"","revision":null,"linked":true}""")
        assertEquals(409, assertFailsWith<APIError.Status> { first.save("device only") }.code)
        take(notes)
        enqueue(saved)
        val doc = access.read()
        take(notes)
        assertFailsWith<IllegalArgumentException> { doc.askOnce("Review", false) }
        enqueue(service)
        enqueue(saved.replace(rev, id))
        assertEquals(409, assertFailsWith<APIError.Status> { doc.askOnce("Review", true) }.code)
        take(side, "GET")
        take(notes)
        current = false
        assertEquals(403, assertFailsWith<APIError.Status> { doc.save("new") }.code)
        assertEquals(10, server.requestCount)
    }

    @Test
    fun oneShotNoteHasNoHistoryNoSideIdAndNoAutomaticRetry() = runBlocking {
        enqueue(saved)
        val doc = access().read()
        take(notes)
        enqueue(service)
        enqueue(saved)
        enqueue("""{"text":"done"}""")
        assertEquals("done", doc.askOnce(" Explain ", true))
        take(side, "GET")
        take(notes)
        take(side, body = """{$selection,"action":"note","text":"Explain","note":"secret"}""")
        enqueue(service)
        enqueue(saved)
        server.enqueue(MockResponse().setBody("""{"environmentId":"home","label":"Main"}"""))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        val count = server.requestCount
        assertFailsWith<APIError.Transport> { doc.askOnce("Review", true) }
        assertEquals(count + 6, server.requestCount)
    }

    @Test
    fun quotesOnlyCurrentPlainMessagesAndSendsOnlyTheirId() = runBlocking {
        val quote = Message(rev, Message.Role.BOT, Message.Kind.TEXT, 1.0, "Quote this")
        assertTrue(SideConversation.canQuote(quote))
        for (invalid in listOf(
            quote.copy(id = "temp"), quote.copy(kind = Message.Kind.ACTIVITY), quote.copy(queued = true),
            quote.copy(text = "x".repeat(4001)), quote.copy(text = "<attached-file>private"),
            quote.copy(text = ""), quote.copy(requestPending = true), quote.copy(setupRequest = true),
        )) assertFalse(SideConversation.canQuote(invalid))
        selected = quote
        enqueue(service)
        val chat = access(owner = false).sideChat()
        take(side, "GET")
        enqueue(reply)
        assertEquals("answer", chat.ask("What?", quote))
        take(side, body = """{$selection,"action":"ask","pairs":0,"text":"What?","quoteId":"$rev"}""")
        enqueue(service)
        val stale = access().sideChat()
        take(side, "GET")
        selected = quote.copy(text = "Changed")
        assertFailsWith<APIError.Status> { stale.ask("What?", quote) }
        assertEquals(6, server.requestCount)
    }

    @Test
    fun sideChatUsesAnExactModelAndPairCountAndSavesOnlyOnce() = runBlocking {
        val access = access(owner = false)
        assertFalse(access.canEditDocument)
        assertFailsWith<IllegalArgumentException> { access.read() }
        assertEquals(0, server.requestCount)
        enqueue(service.replace("small", "other"))
        assertFailsWith<APIError.Transport> { access.sideChat() }
        take(side, "GET")
        enqueue(service)
        val chat = access.sideChat()
        take(side, "GET")
        assertTrue(chat.canAsk)
        assertFalse(chat.canSave)
        enqueue(reply)
        assertEquals("answer", chat.ask("One"))
        take(side, body = """{$selection,"action":"ask","pairs":0,"text":"One"}""")
        enqueue(reply)
        assertEquals("answer", chat.ask("Two"))
        take(side, body = """{$selection,"action":"ask","pairs":1,"sideId":"$id","text":"Two"}""")
        enqueue("""{"threadId":"$rev"}""", 201)
        chat.save()
        take(side, body = """{$selection,"action":"save","pairs":2,"sideId":"$id"}""")
        chat.close()
        assertFalse(chat.canAsk || chat.canSave)
        assertFailsWith<IllegalArgumentException> { chat.save() }
        assertEquals(10, server.requestCount)
    }

    @Test
    fun malformedAndExpiredChatsCannotSilentlyRestart() = runBlocking {
        assertFalse(SideConversation.valid("  "))
        assertFalse(SideConversation.valid("a".repeat(4001)))
        assertFalse(SideConversation.valid("\u0000"))
        enqueue(service)
        val chat = access().sideChat()
        take(side, "GET")
        enqueue(reply)
        chat.ask("One")
        take(side, body = """{$selection,"action":"ask","pairs":0,"text":"One"}""")
        enqueue("""{"error":"expired"}""", 404)
        enqueue("{}")
        assertEquals(404, assertFailsWith<APIError.Status> { chat.ask("Two") }.code)
        take(side, body = """{$selection,"action":"ask","pairs":1,"sideId":"$id","text":"Two"}""")
        withContext(Dispatchers.IO) { take("$side?sideId=$id", "DELETE") }
        assertFalse(chat.canSave || chat.canAsk)
        for (wire in listOf(empty.replace("\"\"", "\"text\""), saved.replace(rev, "bad"), saved.replace("secret", "x".repeat(16001)))) {
            enqueue(wire)
            assertFailsWith<APIError.Transport> { access().read() }
            take(notes)
        }
    }
}
