package com.openmausbot.companion.core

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
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy

class ExecutionClientTest {
    private val server = MockWebServer()
    private lateinit var connection: Connection
    private lateinit var client: CompanionClient
    private val environment = """{"environmentId":"test-server","label":"Main"}"""
    private val policy = """{"paused":false,"agyEnabled":false,"executionMinutes":60,"queueMinutes":1440,"approvalMinutes":15,"graceMinutes":5,"disconnectMinutes":2,"retentionMinutes":1440}"""
    private val status = """{"revision":7,"primary":"online","queued":2,"active":true,"uncertain":["example-id"],"policy":$policy}"""

    @BeforeTest
    fun setUp() {
        server.start()
        connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "test-server",
            serverScopes = listOf("client", "admin"),
        )
        client = CompanionClient(connection, "device-token")
    }

    @AfterTest
    fun close() {
        server.shutdown()
    }

    private fun enqueue(body: String, code: Int = 200) {
        server.enqueue(MockResponse().setBody(environment))
        server.enqueue(MockResponse().setResponseCode(code).setBody(body))
    }

    private fun take(method: String, path: String) = server.takeRequest().let { identity ->
        assertEquals("/.well-known/openbot/environment", identity.path)
        assertNull(identity.getHeader("Authorization"))
        server.takeRequest().also {
            assertEquals(path, it.path)
            assertEquals(method, it.method)
            assertEquals("Bearer device-token", it.getHeader("Authorization"))
        }
    }

    @Test
    fun noOwnerRequestForCompanionOnlyClientsOrOldServers() = runBlocking {
        val viewer = CompanionClient(connection.copy(serverScopes = listOf("client")), "viewer")
        assertNull(viewer.executionIfAvailable({ true }))
        val companion = CompanionClient(connection.copy(serverEnvironmentId = null), "companion")
        assertNull(companion.executionIfAvailable({ true }))
        assertNull(client.executionIfAvailable({ false }))
        assertEquals(0, server.requestCount)
        enqueue("""{"features":{}}""")
        assertNull(client.executionIfAvailable({ true }))
        take("GET", "/api/config")
        assertEquals(2, server.requestCount)
        enqueue("""{"error":"forbidden"}""", 403)
        assertNull(client.executionIfAvailable({ true }, ConfigStatus(serverExecution = true)))
        take("GET", "/api/execution?links=1")
        assertEquals(4, server.requestCount)
    }

    @Test
    fun serverStatusAndPolicyStayBoundToTheOriginalRevisionAndConnection() = runBlocking {
        enqueue("""{"serverExecution":true}""")
        enqueue(status)
        val snapshot = assertNotNull(client.executionIfAvailable({ true }))
        take("GET", "/api/config")
        take("GET", "/api/execution?links=1")
        assertEquals(2, snapshot.queued)
        assertEquals("online", snapshot.primary)
        assertTrue(snapshot.active)
        var current = true
        val control = ExecutionControl(client, snapshot) { current }
        val edited = snapshot.policy.copy(paused = true, graceMinutes = 20)
        enqueue("""{"error":"changed"}""", 409)
        assertEquals(409, assertFailsWith<APIError.Status> { control.save(edited) }.code)
        val sent = CompanionJson.parseToJsonElement(take("PUT", "/api/execution").body.readUtf8())
        val expected = policy.replace("\"paused\":false", "\"paused\":true").replace("\"graceMinutes\":5", "\"graceMinutes\":20")
        assertEquals(CompanionJson.parseToJsonElement("""{"revision":7,"policy":$expected}"""), sent)
        assertEquals(6, server.requestCount)
        enqueue(status.replace("\"revision\":7", "\"revision\":8"))
        val refreshed = control.refresh()
        assertEquals(8L, refreshed.status.revision)
        take("GET", "/api/execution?links=1")
        current = false
        assertEquals(403, assertFailsWith<APIError.Status> { refreshed.save(edited) }.code)
        assertEquals(8, server.requestCount)
    }

    @Test
    fun laptopStatusIsOptionalAndSupportsConcurrentWorkAndBlockedReasons() = runBlocking {
        enqueue(status)
        assertNull(client.executionStatus().laptop)
        take("GET", "/api/execution?links=1")
        for (name in listOf("ready", "busy", "locked", "unavailable", "disconnected", "unenrolled", "future")) {
            enqueue(status.dropLast(1) + ""","laptop":{"state":"$name","active":3}}""")
            assertEquals(LaptopStatus(name, 3), client.executionStatus().laptop)
            take("GET", "/api/execution?links=1")
        }
        enqueue(status.dropLast(1) + ""","laptop":{"state":"ready","active":-1}}""")
        assertFailsWith<APIError.Transport> { client.executionStatus() }
        assertEquals(18, server.requestCount)
    }

    @Test
    fun optionalStepDetailsStaySeparateFromPermissionToRelease() = runBlocking {
        enqueue(status)
        assertTrue(client.executionStatus().steps.isEmpty())
        take("GET", "/api/execution?links=1")
        val step = """{"id":"other","kind":"turn","executor":"laptop","state":"approval","started":1,"deadline":2}"""
        val interrupted = """{"id":"example-id","kind":"agy","executor":"second","state":"uncertain"}"""
        fun data(detail: String) = status.dropLast(1) + ""","steps":[$detail]}"""
        enqueue(data("$step,$interrupted"))
        val result = client.executionStatus()
        take("GET", "/api/execution?links=1")
        assertEquals(ExecutionStep("other", "turn", "laptop", "approval", 1L, 2L), result.steps.first())
        assertEquals(ExecutionStep("example-id", "agy", "second", "uncertain"), result.steps.last())
        assertFailsWith<IllegalArgumentException> { ExecutionControl(client, result) { true }.reconcile("other", true) }
        for (invalid in listOf(
            "$step,$step", interrupted.replace("example-id", "unknown-id"),
            step.replace("other", "../other"), step.replace("deadline\":2", "deadline\":-1"),
        )) {
            enqueue(data(invalid))
            assertFailsWith<APIError.Transport> { client.executionStatus() }
            take("GET", "/api/execution?links=1")
        }
    }

    @Test
    fun ownerSeesBoundedDesktopRecoveryReceiptsWithoutActionArguments() = runBlocking {
        val action = """{"operation":"desktop-1","tool":"click","authorizedAt":1000,"result":"unverified"}"""
        val step = """{"id":"example-id","kind":"turn","executor":"laptop","state":"uncertain","started":1,"desktopActions":[$action]}"""
        fun data(value: String) = status.dropLast(1) + ""","steps":[$value]}"""
        enqueue(data(step))
        val received = client.executionStatus()
        assertEquals(DesktopAction("desktop-1", "click", 1000, "unverified"), received.steps.single().desktopActions.single())
        take("GET", "/api/execution?links=1")
        for (invalid in listOf(
            step.replace("unverified", "unknown"),
            step.replace("desktopActions\":[$action]", "desktopActions\":[${List(6) { action.replace("desktop-1", "desktop-$it") }.joinToString()}]"),
            step.replace("\"click\"", "\"private/path\""),
        )) {
            enqueue(data(invalid))
            assertFailsWith<APIError.Transport> { client.executionStatus() }
            take("GET", "/api/execution?links=1")
        }
    }

    @Test
    fun resumeOnlyTheAcknowledgedTurnWithRemainingInstructions() = runBlocking {
        val step = """{"id":"example-id","kind":"turn","executor":"main","state":"uncertain","started":1,"recoverableTurn":true}"""
        val held = status.dropLast(1) + ""","steps":[$step]}"""
        val control = ExecutionControl(client, CompanionJson.decodeFromString<ExecutionStatus>(held)) { true }
        assertFailsWith<IllegalArgumentException> { control.reconcile("example-id", false, remainingWork = "Finish") }
        assertFailsWith<IllegalArgumentException> { control.reconcile("example-id", true, remainingWork = "  ") }
        enqueue(status.replace("""["example-id"]""", "[]"))
        control.reconcile("example-id", true, remainingWork = " Check totals ")
        val sent = take("POST", "/api/execution/reconcile")
        assertEquals(
            CompanionJson.parseToJsonElement("""{"id":"example-id","confirmedStopped":true,"remainingWork":"Check totals"}"""),
            CompanionJson.parseToJsonElement(sent.body.readUtf8()),
        )
    }

    @Test
    fun skipNeedsTeamReviewAndExplicitConfirmation() = runBlocking {
        val step = """{"id":"example-id","kind":"turn","executor":"main","state":"uncertain","started":1,"teamReview":true}"""
        val held = status.dropLast(1) + ""","steps":[$step]}"""
        val control = ExecutionControl(client, CompanionJson.decodeFromString<ExecutionStatus>(held)) { true }
        assertFailsWith<IllegalArgumentException> { control.reconcile("example-id", false, skip = true) }
        enqueue(status.replace("""["example-id"]""", "[]"))
        control.reconcile("example-id", true, skip = true)
        val sent = take("POST", "/api/execution/reconcile")
        assertEquals(
            CompanionJson.parseToJsonElement("""{"id":"example-id","confirmedStopped":true,"skipInterruptedStep":true}"""),
            CompanionJson.parseToJsonElement(sent.body.readUtf8()),
        )
    }

    @Test
    fun lostReleaseResponseIsNotResentAndCanBeRechecked() = runBlocking {
        val control = ExecutionControl(client, CompanionJson.decodeFromString<ExecutionStatus>(status)) { true }
        server.enqueue(MockResponse().setBody(environment))
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        assertFailsWith<APIError.Transport> { control.reconcile("example-id", true) }
        take("POST", "/api/execution/reconcile")
        enqueue(status.replace("""["example-id"]""", "[]"))
        val refreshed = control.refresh()
        assertTrue(refreshed.status.uncertain.isEmpty())
        take("GET", "/api/execution?links=1")
        assertEquals(4, server.requestCount)
    }

    @Test
    fun recoveryRequiresAnExplicitConfirmationForAnUncertainStep() = runBlocking {
        val control = ExecutionControl(client, CompanionJson.decodeFromString<ExecutionStatus>(status)) { true }
        assertFailsWith<IllegalArgumentException> { control.reconcile("example-id", true, skip = true) }
        assertFailsWith<IllegalArgumentException> { control.reconcile("another-id", true) }
        assertFailsWith<IllegalArgumentException> { control.reconcile("example-id", false) }
        assertFailsWith<IllegalArgumentException> { client.reconcileExecution("../example-id", true) }
        assertEquals(0, server.requestCount)
        enqueue(status.replace("""["example-id"]""", "[]"))
        val next = control.reconcile("example-id", true)
        val sent = take("POST", "/api/execution/reconcile")
        assertEquals(
            CompanionJson.parseToJsonElement("""{"id":"example-id","confirmedStopped":true}"""),
            CompanionJson.parseToJsonElement(sent.body.readUtf8()),
        )
        assertTrue(next.status.uncertain.isEmpty())
        assertFailsWith<IllegalArgumentException> { next.reconcile("example-id", true) }
        assertEquals(2, server.requestCount)
    }

    @Test
    fun serverIdentityIsCheckedBeforeWritingAndBeforeReturningTheResult() = runBlocking {
        val snapshot = CompanionJson.decodeFromString<ExecutionStatus>(status)
        val control = ExecutionControl(client, snapshot) { true }
        server.enqueue(MockResponse().setBody(environment.replace("test-server", "different-server")))
        assertEquals(401, assertFailsWith<APIError.Status> { control.save(snapshot.policy) }.code)
        assertNull(server.takeRequest().getHeader("Authorization"))
        assertEquals(1, server.requestCount)
        var calls = 0
        val replacement = ExecutionControl(client, snapshot) { ++calls == 1 }
        enqueue(status)
        assertEquals(403, assertFailsWith<APIError.Status> { replacement.refresh() }.code)
        take("GET", "/api/execution?links=1")
        assertEquals(3, server.requestCount)
    }

    @Test
    fun minuteBoundsDistinguishEmptyFromInvalidTextAndRejectInvalidWireValues() = runBlocking {
        val limits = CompanionJson.decodeFromString<ExecutionPolicy>(policy)
        for (field in ExecutionLimit.entries) {
            assertTrue(field.accepts("", inherit = true))
            assertFalse(field.accepts("", inherit = false))
            assertTrue(field.accepts(field.minutes.first.toString(), inherit = false))
            assertTrue(field.accepts(field.minutes.last.toString(), inherit = false))
            for (invalid in listOf("0", "1.5", "-3", " 2", "+1", "999999999999", (field.minutes.last + 1).toString())) {
                assertFalse(field.accepts(invalid, inherit = true))
            }
        }
        for (invalid in listOf(
            limits.copy(executionMinutes = 4), limits.copy(queueMinutes = 10_081),
            limits.copy(approvalMinutes = 241), limits.copy(graceMinutes = 0),
            limits.copy(disconnectMinutes = 61), limits.copy(retentionMinutes = 1441),
        )) assertFailsWith<IllegalArgumentException> { client.updateExecution(7, invalid) }
        assertFailsWith<IllegalArgumentException> { client.updateExecution(0, limits) }
        assertEquals(0, server.requestCount)
        enqueue(status.replace("\"queueMinutes\":1440", "\"queueMinutes\":0"))
        assertFailsWith<APIError.Transport> { client.executionStatus() }
        assertEquals(2, server.requestCount)
    }

    @Test
    fun sparseRoutineLimitsAreIndependentFromTimeoutAndClearedOnlyByExplicitNull() = runBlocking {
        val schedule = RoutineSchedule.daily("08:30", listOf(1))
        val input = RoutineInput("Example", "Prompt", "b1", schedule = schedule, timeoutMinutes = 45)
        val overrides = RoutineExecution(queueMinutes = 2, graceMinutes = 10)
        val routine = """{"id":"r1","name":"Example","prompt":"Prompt","botId":"b1","runOn":"maus","enabled":true,"schedule":{"type":"daily","time":"08:30","weekdays":[1]},"durationMinutes":30,"timeoutMinutes":45,"createdAt":1,"updatedAt":2,"execution":{"queueMinutes":2,"graceMinutes":10}}"""
        val response = """{"routine":$routine}"""
        assertFailsWith<IllegalArgumentException> { client.createRoutine(input.copy(execution = overrides.copy(graceMinutes = 61))) }
        assertEquals(0, server.requestCount)
        enqueue(response)
        assertEquals(overrides, client.createRoutine(input.copy(execution = overrides)).execution)
        val create = CompanionJson.parseToJsonElement(take("POST", "/api/routines").body.readUtf8()).jsonObject
        assertEquals(CompanionJson.parseToJsonElement("""{"queueMinutes":2,"graceMinutes":10}"""), create["execution"])
        assertEquals("45", create["timeoutMinutes"].toString())
        enqueue(response)
        client.updateRoutine("r1", input)
        assertFalse("execution" in CompanionJson.parseToJsonElement(take("PATCH", "/api/routines/r1").body.readUtf8()).jsonObject)
        enqueue(response)
        client.updateRoutine("r1", input.copy(clearExecution = true))
        val patch = CompanionJson.parseToJsonElement(take("PATCH", "/api/routines/r1").body.readUtf8()).jsonObject
        assertEquals(JsonNull, patch["execution"])
        assertEquals("45", patch["timeoutMinutes"].toString())
    }
}
