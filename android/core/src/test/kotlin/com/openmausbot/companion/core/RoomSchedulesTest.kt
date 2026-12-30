package com.openmausbot.companion.core

import java.util.UUID
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class RoomSchedulesTest {
    private val server = MockWebServer()
    private val task = BotTask("mine", "Plan", 1.0)
    private val room = Room(
        "room", "mine", "Team", listOf("a", "b"), GroupResponder("auto"), "", false, 0.0,
        tasks = listOf(task),
    )
    private val bots = listOf("a" to "Ann", "b" to "Ann Lee").map { (id, name) ->
        Bot(id, id, name, "", "", false, "blue", false, ModelSelection("model", "local"), 0.0)
    }
    private val audience = requireNotNull(RoomAudience.from(room, bots))
    private val id = UUID.randomUUID().toString()
    private val revision = UUID.randomUUID().toString()
    private val at = System.currentTimeMillis() + 3_600_000
    private val text = "@Ann Lee draft"
    private val saved = """{"id":"$id","revision":"$revision","at":$at,"text":"$text","status":"pending","memberIds":["a","b"],"responderIds":["b"]}"""
    private val empty = """{"schedules":[]}"""
    private lateinit var client: CompanionClient
    private var current = true

    @BeforeTest
    fun setup() {
        server.start()
        val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "mine", serverScopes = listOf("client", "admin"),
        )
        client = CompanionClient(connection, "device-token")
    }

    @AfterTest
    fun close() = server.shutdown()

    private fun enqueue(value: String, code: Int = 200) {
        server.enqueue(MockResponse().setBody("""{"environmentId":"mine","label":"Server"}"""))
        server.enqueue(MockResponse().setResponseCode(code).setBody(value))
    }

    private fun take(action: String): JsonObject {
        val probe = server.takeRequest()
        assertNull(probe.getHeader("Authorization"))
        assertEquals("/.well-known/openbot/environment", probe.path)
        val request = server.takeRequest()
        assertEquals("Bearer device-token", request.getHeader("Authorization"))
        assertEquals("POST", request.method)
        assertEquals("/api/groups/room/tasks/mine/schedules", request.path)
        return CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject.also {
            assertEquals("\"$action\"", it["action"].toString())
        }
    }

    private suspend fun open(vararg rows: String, canEdit: Boolean = false): RoomSchedules {
        enqueue("""{"review":true}""")
        val status = assertNotNull(RoomSchedules.open(client, audience) { current })
        assertTrue(status.needsReview)
        assertEquals(setOf("action"), take("status").keys)
        val capability = if (canEdit) ""","canEdit":true""" else ""
        enqueue("""{"schedules":[${rows.joinToString(",")}]$capability}""")
        return status.list().also { assertEquals(setOf("action"), take("list").keys) }
    }

    @Test
    fun audienceMirrorsScheduledRoomRoutingAndRejectsClosedHiddenHeldOrWrongTargets() {
        fun ids(text: String) = audience.responders(text).map { it.id }
        assertEquals(listOf("b", "a"), ids("**@ANN LEE** 【@Ann】 @ann"))
        assertEquals(listOf("a", "b"), ids("@Ann Lee (@everyone)"))
        assertEquals(listOf("a", "b"), ids("İ @EVERYONE"))
        assertEquals(emptyList(), ids("@Annette user@Ann /@Ann @Ann李 @Ann_ @everyoneElse @Ann\u0301"))
        assertEquals(emptyList(), ids("No routing for automatic selection"))
        val lead = assertNotNull(RoomAudience.from(room.copy(defaultResponder = GroupResponder("member", "a")), bots))
        assertEquals("a", lead.responders("hello").single().id)
        assertEquals("b", lead.responders(text).single().id)
        val all = assertNotNull(RoomAudience.from(room.copy(defaultResponder = GroupResponder("everyone")), bots))
        assertEquals(room.memberIds, all.responders("hello").map { it.id })
        assertNull(RoomAudience.from(room.copy(dm = true), bots))
        assertNull(RoomAudience.from(room.copy(threadId = "unknown"), bots))
        assertNull(RoomAudience.from(room.copy(id = "../room"), bots))
        assertNull(RoomAudience.from(room, bots.drop(1)))
        assertNull(RoomAudience.from(room, bots.map { it.copy(hidden = true) }))
        val closed = assertNotNull(RoomAudience.from(room.copy(tasks = listOf(task.copy(closedAt = 0.0))), bots))
        assertFalse(closed.eligible(text, null))
        val held = assertNotNull(RoomAudience.from(room.copy(holds = mapOf("b" to JsonObject(emptyMap()))), bots))
        assertFalse(held.eligible(text, null))
        assertTrue(held.eligible("@Ann work", null))
    }

    @Test
    fun explicitCreateAndRevisionBoundCancellationRequireMatchingReceipts() = runBlocking {
        val control = open()
        assertFailsWith<IllegalArgumentException> { control.schedule(id, text, at, false) }
        assertFailsWith<IllegalArgumentException> { control.schedule(id, text, 1, true) }
        assertFailsWith<IllegalArgumentException> { control.schedule(id, "No mention", at, true) }
        assertFailsWith<IllegalArgumentException> { control.schedule(id, text + "a".repeat(20_000), at, true) }
        enqueue("""{"schedules":[$saved]}""")
        val result = control.schedule(id, " $text ", at, true)
        assertEquals(
            CompanionJson.parseToJsonElement("""{"action":"schedule","id":"$id","at":$at,"text":"$text","memberIds":["a","b"],"responderIds":["b"],"confirmed":true}"""),
            take("schedule"),
        )
        val row = assertNotNull(result.rows).single()
        assertFailsWith<IllegalArgumentException> { result.schedule(id, text, at, true) }
        enqueue("""{"schedules":[$saved]}""")
        assertFailsWith<APIError.Transport> { result.cancel(row) }
        take("cancel")
        enqueue(empty)
        assertTrue(assertNotNull(result.cancel(row).rows).isEmpty())
        assertEquals(CompanionJson.parseToJsonElement("""{"action":"cancel","id":"$id","revision":"$revision"}"""), take("cancel"))
        assertEquals(10, server.requestCount)
    }

    @Test
    fun editingPendingOrReviewReplacesTheSameRevisionWithFreshTextTimeAndAudience() = runBlocking {
        for (original in listOf(saved, saved.replace("pending", "review").replace("""["a","b"]""", """["b"]"""))) {
            val control = open(original, canEdit = true)
            val row = assertNotNull(control.rows).single()
            assertTrue(control.canEdit(row))
            val changed = saved.replace(text, "@Ann revised").replace(at.toString(), (at + 1).toString())
                .replace("""["b"]""", """["a"]""").replace(revision, UUID.randomUUID().toString())
            enqueue("""{"schedules":[$changed],"canEdit":true}""")
            val result = control.edit(row, " @Ann revised ", at + 1, true)
            assertEquals(
                CompanionJson.parseToJsonElement("""{"action":"edit","id":"$id","revision":"$revision","at":${at + 1},"text":"@Ann revised","memberIds":["a","b"],"responderIds":["a"],"confirmed":true}"""),
                take("edit"),
            )
            assertTrue(result.canEdit(assertNotNull(result.rows).single()))
            assertFalse(result.canEdit(row))
            assertFailsWith<IllegalArgumentException> { result.edit(row, text, at, true) }
        }
        assertEquals(12, server.requestCount)
    }

    @Test
    fun editsNeedTheCapabilityWritableRowFreshSessionAndCheckedReceiptWithoutRetries() = runBlocking {
        for (control in listOf(
            open(saved),
            open(saved.replace("pending", "uncertain"), canEdit = true),
            open(saved.dropLast(1) + ""","readOnly":true}""", canEdit = true),
        )) {
            val row = assertNotNull(control.rows).single()
            assertFalse(control.canEdit(row))
            assertFailsWith<IllegalArgumentException> { control.edit(row, text, at, true) }
        }
        val control = open(saved, canEdit = true)
        val row = assertNotNull(control.rows).single()
        assertFailsWith<IllegalArgumentException> { control.edit(row, text, at, false) }
        assertFailsWith<IllegalArgumentException> { control.edit(row, text, 1, true) }
        assertFailsWith<IllegalArgumentException> { control.edit(row, "no responder", at, true) }
        enqueue("{}", 409)
        assertEquals(409, assertFailsWith<APIError.Status> { control.edit(row, text, at, true) }.code)
        take("edit")
        for (receipt in listOf(saved, saved.replace(revision, UUID.randomUUID().toString()).replace(text, "$text wrong"))) {
            enqueue("""{"schedules":[$receipt]}""")
            assertFailsWith<APIError.Transport> { control.edit(row, text, at, true) }
            take("edit")
        }
        current = false
        assertFailsWith<APIError.Status> { control.edit(row, text, at, true) }
        assertEquals(22, server.requestCount)
    }

    @Test
    fun timeoutNeverReplaysTheEdit() = runBlocking {
        val control = open(saved, canEdit = true)
        val row = assertNotNull(control.rows).single()
        enqueue("{}", 408)
        server.enqueue(MockResponse().setResponseCode(409))
        assertEquals(408, assertFailsWith<APIError.Status> { control.edit(row, text, at, true) }.code)
        take("edit")
        assertEquals(6, server.requestCount)
    }

    @Test
    fun reviewKeepsTextAndOriginalRespondersButRequiresCurrentMembership() = runBlocking {
        val review = saved.replace("pending", "review").replace("""["a","b"]""", """["b"]""")
        val control = open(review)
        val row = assertNotNull(control.rows).single()
        assertFailsWith<IllegalArgumentException> { control.schedule(id, "$text edited", at, true, row) }
        assertFailsWith<IllegalArgumentException> { control.schedule(UUID.randomUUID().toString(), text, at, true, row) }
        enqueue("""{"schedules":[$saved]}""")
        assertFailsWith<APIError.Transport> { control.schedule(id, text, at, true, row) }
        take("confirm")
        enqueue("""{"schedules":[${saved.replace(revision, UUID.randomUUID().toString())}]}""")
        val confirmed = control.schedule(id, text, at, true, row)
        assertFalse(confirmed.needsReview)
        val sent = take("confirm")
        assertEquals("\"$revision\"", sent["revision"].toString())
        assertEquals("""["a","b"]""", sent["memberIds"].toString())
        assertEquals("""["b"]""", sent["responderIds"].toString())
        assertEquals(8, server.requestCount)
    }

    @Test
    fun sharedRowsCannotChangeAndUncertainOrChangedRespondersCannotReconfirm() = runBlocking {
        val review = saved.replace("pending", "review")
        val readOnly = open(review.dropLast(1) + ""","readOnly":true}""")
        val borrowed = assertNotNull(readOnly.rows).single()
        assertFailsWith<IllegalArgumentException> { readOnly.cancel(borrowed) }
        assertFailsWith<IllegalArgumentException> { readOnly.schedule(id, text, at, true, borrowed) }
        for (body in listOf(saved.replace("pending", "uncertain"), review.replace("""["b"]""", """["a"]"""))) {
            val control = open(body)
            val row = assertNotNull(control.rows).single()
            assertFailsWith<IllegalArgumentException> { control.schedule(id, text, at, true, row) }
        }
        assertEquals(12, server.requestCount)
    }

    @Test
    fun oldServersNonOwnersChangedSessionsAndFailedRequestsNeverRetry() = runBlocking {
        val other = client.connection.copy(serverScopes = listOf("client"))
        assertNull(RoomSchedules.open(CompanionClient(other, "other"), audience) { true })
        assertNull(RoomSchedules.open(CompanionClient(client.connection.copy(serverEnvironmentId = null), "other"), audience) { true })
        assertEquals(0, server.requestCount)
        enqueue("{}", 404)
        assertNull(RoomSchedules.open(client, audience) { true })
        take("status")
        assertFailsWith<APIError.Transport> { open(saved, saved) }
        take("list")
        val control = open()
        enqueue("{}", 409)
        assertEquals(409, assertFailsWith<APIError.Status> { control.schedule(id, text, at, true) }.code)
        take("schedule")
        current = false
        assertFailsWith<APIError.Status> { control.schedule(id, text, at, true) }
        assertEquals(12, server.requestCount)
    }
}
