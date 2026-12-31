package com.openmausbot.companion.core

import java.util.UUID
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class OwnerDevicesTest {
    private val server = MockWebServer()
    private lateinit var connection: Connection
    private lateinit var control: ExecutionControl
    private var current = true
    private val revision = UUID.randomUUID().toString()
    private val device = UUID.randomUUID().toString()
    private val here = UUID.randomUUID().toString()
    private val schedule = UUID.randomUUID().toString()
    private val uncertain = UUID.randomUUID().toString()
    private val scheduleRevision = "a".repeat(64)
    private val self = """{"id":"$here","label":"Phone","expiresAt":9999999999999,"current":true}"""
    private val old = """{"id":"$device","label":"Phone","expiresAt":9999999999999,"current":false}"""
    private val initial = """{"environmentId":"mine","revision":null,"canInitialize":true,"linked":false,"devices":[]}"""
    private val unlinked = """{"environmentId":"mine","revision":"$revision","canInitialize":false,"linked":false,"devices":[]}"""
    private val linked = """{"environmentId":"mine","revision":"$revision","canInitialize":false,"linked":true,"devices":[$self,$old]}"""
    private val row = """{"id":"$schedule","revision":"$revision","text":"Send later","at":9999999999999,"status":"pending","groupName":"Team","threadTitle":"Plan","transferable":true}"""
    private val blocked = row.replace(schedule, uncertain).replace("pending", "uncertain").replace("true", "false")
    private val preview = """{"scheduleRevision":"$scheduleRevision","hidden":1,"schedules":[$row,$blocked]}"""
    private val status = ExecutionStatus(1, ExecutionPolicy(false, false, 60, 1440, 15, 5, 2, 1440), "online", 0, false, emptyList())

    @BeforeTest
    fun prepare() {
        server.start()
        connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "mine", serverScopes = listOf("client", "admin"),
        )
        control = ExecutionControl(CompanionClient(connection, "my-token"), status) { current }
    }

    @AfterTest
    fun close() = server.shutdown()

    private fun enqueue(body: String, code: Int = 200) {
        server.enqueue(MockResponse().setBody("""{"environmentId":"mine","label":"Main"}"""))
        server.enqueue(MockResponse().setResponseCode(code).setBody(body))
    }

    private fun take(action: String) = server.takeRequest().let { probe ->
        assertNull(probe.getHeader("Authorization"))
        assertEquals("/.well-known/openbot/environment", probe.path)
        val request = server.takeRequest()
        assertEquals("/api/owner-devices", request.path)
        assertEquals("POST", request.method)
        assertEquals("Bearer my-token", request.getHeader("Authorization"))
        CompanionJson.parseToJsonElement(request.body.readUtf8()).jsonObject.also {
            assertEquals("\"$action\"", it.getValue("action").toString())
            if (action != "status") assertEquals("\"mine\"", it.getValue("environmentId").toString())
            if (action != "status" && action != "initialize") assertEquals("\"$revision\"", it.getValue("revision").toString())
        }
    }

    @Test
    fun firstAndSubsequentSessionsUseSeparateConfirmedActions() = runBlocking {
        enqueue(initial)
        val first = control.ownerDevices()
        assertTrue(first.canInitialize)
        take("status")
        assertFailsWith<IllegalArgumentException> { first.requestCode() }
        assertFailsWith<IllegalArgumentException> { first.initialize(false) }
        enqueue(linked)
        val active = first.initialize(true)
        assertEquals(JsonNull, take("initialize")["revision"])
        assertTrue(active.linked)
        assertFailsWith<IllegalArgumentException> { active.requestCode() }
        assertFailsWith<IllegalArgumentException> { active.approve("ABCD-EFGH-JKLM", false) }
        assertFailsWith<IllegalArgumentException> { active.approve("INVALID", true) }
        enqueue(linked)
        active.approve("abcd efgh-JKLM", true)
        val confirm = take("approve")
        assertEquals("\"ABCDEFGHJKLM\"", confirm.getValue("code").toString())
        assertEquals("true", confirm.getValue("confirmed").toString())
        assertEquals(6, server.requestCount)
    }

    @Test
    fun newDeviceCanOnlyRequestACodeAndCodesAreRedacted() = runBlocking {
        enqueue(unlinked)
        val pending = control.ownerDevices()
        take("status")
        assertFailsWith<IllegalArgumentException> { pending.approve("ABCD-EFGH-JKLM", true) }
        assertFailsWith<IllegalArgumentException> { pending.initialize(true) }
        enqueue("""{"code":"ABCD-EFGH-JKLM","expiresAt":9999999999999}""")
        val challenge = pending.requestCode()
        assertEquals("ABCD-EFGH-JKLM", challenge.code)
        assertFalse(challenge.toString().contains(challenge.code))
        take("request")
        assertEquals(4, server.requestCount)
    }

    @Test
    fun selectiveTransferPinsDeviceAndBothRevisionsAndRejectsUnknownOrUncertainSends() = runBlocking {
        enqueue(linked)
        val devices = control.ownerDevices()
        take("status")
        assertFailsWith<IllegalArgumentException> { devices.preview(devices.devices.first()) }
        assertFailsWith<IllegalArgumentException> { devices.preview(devices.devices.last().copy(id = here)) }
        enqueue(preview)
        val review = devices.preview(devices.devices.last())
        assertEquals("\"$device\"", take("preview")["deviceId"].toString())
        assertEquals(1, review.hidden)
        assertFailsWith<IllegalArgumentException> { review.revoke(setOf(schedule), false) }
        assertFailsWith<IllegalArgumentException> { review.revoke(setOf(uncertain), true) }
        assertFailsWith<IllegalArgumentException> { review.revoke(setOf("unknown"), true) }
        enqueue(linked.replace(",$old", ""))
        val remaining = review.revoke(setOf(schedule), true)
        assertTrue(remaining.devices.single().current)
        val payload = take("revoke")
        assertEquals("\"$device\"", payload["deviceId"].toString())
        assertEquals("\"$scheduleRevision\"", payload["scheduleRevision"].toString())
        assertEquals("true", payload["confirmed"].toString())
        assertEquals(CompanionJson.parseToJsonElement("""[{"id":"$schedule","revision":"$revision"}]"""), payload["transfer"])
        assertEquals(6, server.requestCount)
    }

    @Test
    fun mismatchedSessionInvalidPreviewAndConflictsNeverResumeTheMutation() = runBlocking {
        enqueue(linked.replace("mine", "other"))
        assertFailsWith<APIError.Transport> { control.ownerDevices() }
        enqueue(linked)
        val devices = control.ownerDevices()
        enqueue(preview.replace("uncertain", "pending").replace("false", "true").replace(uncertain, schedule))
        assertFailsWith<APIError.Transport> { devices.preview(devices.devices.last()) }
        enqueue(preview)
        val review = devices.preview(devices.devices.last())
        enqueue("{}", 409)
        assertEquals(409, assertFailsWith<APIError.Status> { review.revoke(emptySet(), true) }.code)
        current = false
        assertEquals(403, assertFailsWith<APIError.Status> { review.revoke(emptySet(), true) }.code)
        val viewer = ExecutionControl(CompanionClient(connection.copy(serverScopes = listOf("client")), "viewer"), status) { true }
        assertEquals(403, assertFailsWith<APIError.Status> { viewer.ownerDevices() }.code)
        assertEquals(10, server.requestCount)
    }
}
