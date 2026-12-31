package com.openmausbot.companion.core

import java.util.UUID
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy

class AgyTest {
    private val server = MockWebServer()
    private val target = ChatTarget.Bot(UUID.randomUUID().toString(), UUID.randomUUID().toString())
    private val message = Message(UUID.randomUUID().toString(), Message.Role.USER, Message.Kind.TEXT, 1.0, "Private draft")
    private val ids = """"botId":"${target.botId}","threadId":"${target.threadId}","requestId":"${message.id}""""
    private val id = "a".repeat(64)
    private val revision = "b".repeat(64)
    private val receipt = """{"id":"$id"}"""
    private val ready = """{"status":"ready","revision":"$revision","text":"Review","files":["draft.txt"]}"""
    private val running = """{"id":"$id","status":"running","pending":true,"stopping":false}"""
    private val environment = """{"environmentId":"personal","label":"Main"}"""
    private lateinit var client: CompanionClient
    private var current = true

    @BeforeTest
    fun setUp() {
        server.start()
        val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "personal", serverScopes = listOf("client", "admin"),
        )
        client = CompanionClient(connection, "device-token")
    }

    @AfterTest
    fun tearDown() = server.shutdown()

    private fun enqueue(body: String, code: Int = 200) {
        server.enqueue(MockResponse().setBody(environment))
        server.enqueue(MockResponse().setResponseCode(code).setBody(body))
    }

    private fun take(path: String = "/api/agy", method: String = "POST", expected: String? = null) {
        val probe = server.takeRequest()
        assertNull(probe.getHeader("Authorization"))
        assertEquals("/.well-known/openbot/environment", probe.path)
        val request = server.takeRequest()
        assertEquals("Bearer device-token", request.getHeader("Authorization"))
        assertEquals(method, request.method)
        assertEquals(path, request.path)
        if (expected == null) assertEquals(0L, request.bodySize)
        else assertEquals(json(expected), json(request.body.readUtf8()))
    }

    private fun json(value: String): JsonObject = CompanionJson.parseToJsonElement(value).jsonObject

    private suspend fun open(): AgyChat {
        enqueue("""{"agySummary":true}""")
        val chat = assertNotNull(AgyChat.open(client, target) { current })
        take("/api/config", "GET")
        return chat
    }

    private suspend fun inspect(body: String): AgyView {
        val chat = open()
        enqueue(body)
        val view = chat.inspect(message)
        take(expected = """{"action":"inspect",$ids}""")
        return view
    }

    @Test
    fun requiresLivePairedAdminAndAdvertisedFeature() = runBlocking {
        listOf(
            client.connection.copy(serverScopes = listOf("client")),
            client.connection.copy(serverEnvironmentId = null),
        ).forEach { connection ->
            assertNull(AgyChat.open(CompanionClient(connection, "token"), target) { true })
        }
        assertNull(AgyChat.open(client, target.copy(botId = "unknown")) { true })
        assertNull(AgyChat.open(client, target) { false })
        assertEquals(0, server.requestCount)
        enqueue("""{"serverExecution":true}""")
        assertNull(AgyChat.open(client, target) { true })
        take("/api/config", "GET")
        val chat = open()
        current = false
        val before = server.requestCount
        assertFailsWith<APIError.Status> { chat.inspect(message) }
        assertEquals(before, server.requestCount)
    }

    @Test
    fun excludesPendingAndThirdPartyMessages() {
        assertTrue(message.canAskAgy)
        assertFalse(message.copy(role = Message.Role.BOT).canAskAgy)
        assertFalse(message.copy(kind = Message.Kind.SCREEN).canAskAgy)
        assertFalse(message.copy(id = "local").canAskAgy)
        assertFalse(message.copy(via = "api").canAskAgy)
        assertFalse(message.copy(steered = true).canAskAgy)
        for (field in listOf(
            """"peerAsk":{}""", """"relay":{}""", """"fromApp":{}""", """"automation":{}""",
            """"reaction":"👍"""", """"setupRequest":true""", """"queued":true""",
            """"requestPending":true""", """"aside":true""", """"webhookPost":true""", """"relayed":true""",
            """"requestCancelled":true""",
        )) {
            val wire = """{"id":"${message.id}","role":"user","kind":"text","at":0,$field}"""
            assertFalse(CompanionJson.decodeFromString<Message>(wire).canAskAgy)
        }
    }

    @Test
    fun textOnlySummaryRequiresAConfirmationAndUsesOnlyReviewedIdsAndRevision() = runBlocking {
        val review = assertIs<AgyReview>(inspect(ready))
        assertEquals("Review", review.text)
        assertEquals(listOf("draft.txt"), review.files)
        assertFalse(review.canAsk)
        assertFalse(review.canSubmit(false, "read this"))
        assertFailsWith<IllegalArgumentException> { review.submit(false, false) }
        enqueue(receipt, 202)
        enqueue(running)
        val task = review.submit(true, false)
        take(expected = """{"action":"summarize",$ids,"revision":"$revision","confirmed":true,"shareAttachments":false}""")
        take("/api/agy/$id", "GET")
        assertEquals(AgyPhase.RUNNING, task.phase)
        assertTrue(task.canCancel)
        val before = server.requestCount
        assertFailsWith<IllegalArgumentException> { review.submit(true, false) }
        assertFailsWith<IllegalArgumentException> { task.recover() }
        assertEquals(before, server.requestCount)
    }

    @Test
    fun questionOnlyOnCapableServersAndFilesRequireSeparateOptIn() = runBlocking {
        val filesOnly = ready.replace("Review", "").replace("}", ""","canAsk":true,"future":true}""")
        val review = assertIs<AgyReview>(inspect(filesOnly))
        assertTrue(review.canAsk)
        assertFalse(review.canSubmit(false, "Explain"))
        assertFalse(review.canSubmit(true, " "))
        assertFalse(review.canSubmit(true, "a".repeat(2001)))
        assertFalse(review.canSubmit(true, "a\u0000b"))
        assertFalse(review.canSubmit(true, "<attached-file path='local'/>"))
        assertFalse(review.canSubmit(true, "a\u0003b"))
        assertTrue(review.canSubmit(true, "💡\nRead page 2."))
        enqueue(receipt, 202)
        enqueue(running)
        review.submit(true, true, " Explain ")
        take(expected = """{"action":"ask",$ids,"revision":"$revision","confirmed":true,"shareAttachments":true,"question":" Explain "}""")
        take("/api/agy/$id", "GET")
        val plain = assertIs<AgyReview>(inspect(ready.replace("\"draft.txt\"", "")))
        assertFalse(plain.canSubmit(true, ""))
    }

    @Test
    fun refreshCancelAndRecoverStayOnOriginalReceiptEvenForPendingDelivery() = runBlocking {
        val task = assertIs<AgyJob>(inspect(running))
        enqueue(receipt, 202)
        enqueue(running.replace("false", "true"))
        val stopping = task.cancel()
        take("/api/agy/$id/cancel", expected = "{}")
        take("/api/agy/$id", "GET")
        assertTrue(stopping.stopping)
        assertFalse(stopping.canCancel)
        enqueue(running.replace("running", "completed").replace("}", ""","recoverable":true}"""))
        val recoverable = stopping.refresh()
        take("/api/agy/$id", "GET")
        assertTrue(recoverable.recoverable)
        assertFalse(recoverable.canCancel)
        enqueue(receipt, 202)
        enqueue(running.replace("running", "completed").replace("true", "false"))
        val complete = recoverable.recover()
        take("/api/agy/$id/recover", expected = "{}")
        take("/api/agy/$id", "GET")
        assertFalse(complete.pending)
        assertFalse(complete.canCancel)
        assertEquals(AgyPhase.COMPLETED, complete.phase)
    }

    @Test
    fun staleReviewBadIdentityAndLostResponsesCannotReplayASubmission() = runBlocking {
        val chat = open()
        enqueue("""{"error":"Disabled","code":"agy_disabled"}""", 409)
        assertEquals("agy_disabled", assertFailsWith<APIError.Status> { chat.inspect(message) }.serverCode)
        take(expected = """{"action":"inspect",$ids}""")
        val conflict = assertIs<AgyReview>(inspect(ready))
        enqueue("""{"error":"Conflict"}""", 409)
        assertEquals(409, assertFailsWith<APIError.Status> { conflict.submit(true, true) }.code)
        take(expected = """{"action":"summarize",$ids,"revision":"$revision","confirmed":true,"shareAttachments":true}""")
        assertFalse(conflict.canSubmit(true, ""))
        val lost = assertIs<AgyReview>(inspect(ready))
        server.enqueue(MockResponse().setBody(environment))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        val before = server.requestCount
        assertFailsWith<APIError.Transport> { lost.submit(true, false) }
        assertFailsWith<IllegalArgumentException> { lost.submit(true, false) }
        assertEquals(before + 2, server.requestCount)
        server.takeRequest()
        server.takeRequest()
        val stale = assertIs<AgyReview>(inspect(ready))
        server.enqueue(MockResponse().setBody(environment.replace("personal", "other")))
        val count = server.requestCount
        assertFailsWith<APIError.Status> { stale.submit(true, false) }
        assertEquals(count + 1, server.requestCount)
    }

    @Test
    fun refusesUnsafeNamesMalformedIdsAndMismatchedJobReceipts() = runBlocking {
        val chat = open()
        for (body in listOf(
            ready.replace("draft.txt", "../draft.txt"), ready.replace("draft.txt", "a\u202eb.txt"),
            ready.replace(revision, "123"), ready.replace("draft.txt", "a".repeat(256)),
            ready.replace("Review", "x".repeat(65537)), running.replace(id, "../job"), running.replace("running", "unknown"),
        )) {
            enqueue(body)
            assertFailsWith<APIError.Transport> { chat.inspect(message) }
            take(expected = """{"action":"inspect",$ids}""")
        }
        val job = assertIs<AgyJob>(inspect(running))
        enqueue(running.replace(id, revision))
        assertFailsWith<APIError.Transport> { job.refresh() }
        take("/api/agy/$id", "GET")
        enqueue(receipt.replace(id, revision))
        assertFailsWith<APIError.Transport> { job.cancel() }
        take("/api/agy/$id/cancel", expected = "{}")
        val review = assertIs<AgyReview>(inspect(ready))
        enqueue(receipt.replace(id, "../job"), 202)
        assertFailsWith<APIError.Transport> { review.submit(true, false) }
        take(expected = """{"action":"summarize",$ids,"revision":"$revision","confirmed":true,"shareAttachments":false}""")
    }

    @Test
    fun revocationBetweenSubmissionAndPollingStopsRequests() = runBlocking {
        var checks = 0
        enqueue("""{"agySummary":true}""")
        val chat = assertNotNull(AgyChat.open(client, target) { it == null || ++checks <= 3 })
        take("/api/config", "GET")
        enqueue(ready)
        val review = assertIs<AgyReview>(chat.inspect(message))
        take(expected = """{"action":"inspect",$ids}""")
        enqueue(receipt, 202)
        val before = server.requestCount
        assertFailsWith<APIError.Status> { review.submit(true, false) }
        assertEquals(before + 2, server.requestCount)
    }
}
