package com.openmausbot.companion.core

import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy

class ExecutionHistoryTest {
    private val server = MockWebServer()
    private lateinit var client: CompanionClient
    private val policy = ExecutionPolicy(false, false, 60, 1440, 15, 5, 2, 1440)
    private val status = ExecutionStatus(1, policy, "online", 0, false, listOf("turn"))
    private var current = true
    private val target = BranchTarget("Owner/project", "release/1.2", "a".repeat(40))
    private val turn = """{"id":"turn","kind":"turn","state":"uncertain","executor":"laptop","ready":1,"started":2,"branchChecks":[]}"""
    private val result = """{"branchChecks":[{"repository":"Owner/project","branch":"release/1.2","expected":"${target.expected}","observed":null,"checkedAt":3}]}"""
    private val path = "/api/execution/history"

    @BeforeTest
    fun start() {
        server.start()
        val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "env", serverScopes = listOf("admin", "client"),
        )
        client = CompanionClient(connection, "private-token")
    }

    @AfterTest
    fun close() = server.shutdown()

    private fun enqueue(body: String) {
        identity()
        server.enqueue(MockResponse().setBody(body))
    }

    private fun identity() {
        server.enqueue(MockResponse().setBody("""{"environmentId":"env","label":"Main"}"""))
    }

    private fun request(method: String = "GET", url: String = if (method == "GET") "$path?links=1" else path): String {
        assertNull(server.takeRequest().getHeader("Authorization"))
        val request = server.takeRequest()
        assertEquals("Bearer private-token", request.getHeader("Authorization"))
        assertEquals(url, request.path)
        assertEquals(method, request.method)
        return request.body.readUtf8()
    }

    @Test
    fun cursorPaginationAndDependenciesStayWithTheCurrentOwner() = runBlocking {
        val first = """{"entries":[$turn],"before":9}"""
        enqueue(first)
        enqueue("""{"entries":[{"id":"old","threadId":"thread-1","kind":"agy","executor":"second","state":"completed","ready":1,
            "handoff":{"root":"root","parent":"parent","assignment":"child","attempt":3,"activeMs":12}}]}""")
        enqueue(first)
        val history = ExecutionControl(client, status) { current }.history()
        assertTrue(history.hasOlder)
        assertFalse(history.hasNewer)
        val older = history.older()
        assertFalse(older.hasOlder)
        assertEquals("thread-1", older.entries.single().threadId)
        assertEquals(ExecutionHandoff("root", "child", "parent", 3, 12), older.entries.single().handoff)
        assertFailsWith<IllegalArgumentException> { older.checkBranch("old", target, true) }
        assertEquals(history.entries, older.newer().entries)
        request()
        request(url = "$path?links=1&before=9")
        request()
        current = false
        assertFailsWith<APIError.Status> { history.older() }
        assertFailsWith<APIError.Status> { history.checkBranch("turn", target, true) }
        assertEquals(6, server.requestCount)
    }

    @Test
    fun savedDesktopReceiptsRequireAStartedLaptopTurnAndSurviveBranchChecks() = runBlocking {
        val control = ExecutionControl(client, status) { true }
        val action = """{"operation":"op1","tool":"click","authorizedAt":2,"result":"unverified"}"""
        val entry = turn.dropLast(1) + ""","desktopActions":[$action]}"""
        enqueue("""{"entries":[$entry]}""")
        enqueue(result)
        val updated = control.history().checkBranch("turn", target, true)
        assertEquals(DesktopAction("op1", "click", 2, "unverified"), updated.entries.single().desktopActions.single())
        for (bad in listOf(
            entry.replace("laptop", "main"),
            entry.replace("unverified", "unknown"),
            entry.replace(action, "$action,$action"),
            entry.replace(action, List(6) { action.replace("op1", "op$it") }.joinToString()),
            entry.replace(""""started":2,"branchChecks":[],""", ""),
        )) {
            enqueue("""{"entries":[$bad]}""")
            assertFailsWith<APIError.Transport> { control.history() }
        }
    }

    @Test
    fun rejectsOversizeMalformedAndRepeatedPages() = runBlocking {
        val control = ExecutionControl(client, status) { true }
        val many = List(51) { turn.replaceFirst("turn", "turn$it") }.joinToString()
        for (entry in listOf(many, "$turn,$turn", turn.replace("uncertain", "running"), turn.replace("ready\":1", "ready\":-1"))) {
            enqueue("""{"entries":[$entry]}""")
            assertFailsWith<APIError.Transport> { control.history() }
        }
        repeat(2) { enqueue("""{"entries":[$turn],"before":9}""") }
        assertFailsWith<APIError.Transport> { control.history().older() }
        assertEquals(12, server.requestCount)
    }

    @Test
    fun olderServersWithoutChecksAndInvalidEvidenceCannotEnableBranchChecks() = runBlocking {
        val control = ExecutionControl(client, status) { true }
        enqueue("""{"entries":[${turn.substringBefore(",\"branchChecks")} }]}""")
        val history = control.history()
        assertNull(history.entries.single().branchChecks)
        assertFailsWith<IllegalArgumentException> { history.checkBranch("turn", target, true) }
        assertEquals(2, server.requestCount)
        val observation = result.substringAfter("[").substringBefore("]")
        for (invalid in listOf(
            observation.replace("null", "\"bad\""),
            observation.replace("release/1.2", "branch/../main"),
            List(6) { observation }.joinToString(),
        )) {
            enqueue("""{"entries":[${turn.replace("[]", "[$invalid]")}]}""")
            assertFailsWith<APIError.Transport> { control.history() }
        }
    }

    @Test
    fun branchChecksRequireExplicitConsentAndTheReturnedTargetMustMatch() = runBlocking {
        enqueue("""{"entries":[$turn]}""")
        val history = ExecutionControl(client, status) { true }.history()
        request()
        for (invalid in listOf(
            target.copy(repository = "org/.."), target.copy(repository = "https://example.org"),
            target.copy(branch = "test//main"), target.copy(branch = "a.lock/file"),
            target.copy(expected = "fff"),
        )) assertFailsWith<IllegalArgumentException> { history.checkBranch("turn", invalid, true) }
        assertFailsWith<IllegalArgumentException> { history.checkBranch("turn", target, false) }
        assertEquals(2, server.requestCount)
        enqueue(result)
        val checks = requireNotNull(history.checkBranch("turn", target, true).entries.single().branchChecks)
        assertEquals(target, checks.single().target)
        assertNull(checks.single().observed)
        val expected = """{"action":"checkGitHubBranch","confirmed":true,"id":"turn","repository":"Owner/project","branch":"release/1.2","expected":"${target.expected}"}"""
        assertEquals(CompanionJson.parseToJsonElement(expected), CompanionJson.parseToJsonElement(request("POST")))
        enqueue(result.replace("release/1.2", "other"))
        assertFailsWith<APIError.Transport> { history.checkBranch("turn", target, true) }
        assertEquals(6, server.requestCount)
    }

    @Test
    fun immediateRetryHeaderCannotReplayAnOwnerConfirmedCheck() = runBlocking {
        enqueue("""{"entries":[$turn]}""")
        val history = ExecutionControl(client, status) { true }.history()
        identity()
        server.enqueue(MockResponse().setResponseCode(503).addHeader("Retry-After: 0"))
        server.enqueue(MockResponse().setBody(result))
        assertEquals(503, assertFailsWith<APIError.Status> { history.checkBranch("turn", target, true) }.code)
        assertEquals(4, server.requestCount)
    }

    @Test
    fun aLostResponseIsNeverRetriedAndOwnerSwitchDiscardsTheResult() = runBlocking {
        repeat(2) { enqueue("""{"entries":[$turn]}""") }
        var checks = 0
        assertFailsWith<APIError.Status> { ExecutionControl(client, status) { ++checks == 1 }.history() }
        val history = ExecutionControl(client, status) { true }.history()
        identity()
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        assertFailsWith<APIError> { history.checkBranch("turn", target, true) }
        assertEquals(6, server.requestCount)
    }

    @Test
    fun githubResultIsBoundToTheTurnAndExactRequest() = runBlocking {
        val entry = turn.dropLast(1) + ""","effectChecks":[]}"""
        val wanted = GitHubTarget("deployment", "owner/repo", "13", "release", "staging", target.expected)
        val github = """{"kind":"deployment","repository":"owner/repo","reference":"13","source":"release","target":"staging","expected":"${target.expected}"}"""
        val response = """{"effectChecks":[{"request":$github,"checkedAt":55,"observed":"${target.expected}","state":"success"}]}"""
        enqueue("""{"entries":[$entry]}""")
        val history = ExecutionControl(client, status) { current }.history()
        request()
        assertFailsWith<IllegalArgumentException> { history.checkEffect("turn", false, wanted) }
        assertFailsWith<IllegalArgumentException> { history.checkEffect("turn", true, wanted.copy(reference = "../1")) }
        assertEquals(2, server.requestCount)
        enqueue(response)
        val updated = history.checkEffect("turn", true, wanted).entries.single()
        assertEquals("uncertain", updated.state)
        assertEquals("success", updated.effectChecks!!.single().state)
        assertTrue(request("POST").contains(github))
        for (bad in listOf(response.replace("staging", "prod"), response.replace("success", "merged"))) {
            enqueue(bad)
            assertFailsWith<APIError.Transport> { history.checkEffect("turn", true, wanted) }
        }
        current = false
        assertFailsWith<APIError.Status> { history.checkEffect("turn", true, wanted) }
        assertEquals(8, server.requestCount)
    }

    @Test
    fun receiptRequiresAnAdvertisedSourceAndMatchingVerifiedDetails() = runBlocking {
        val entry = turn.dropLast(1) + ""","effectChecks":[],"receiptKinds":["message"]}"""
        val evidence = """{"kind":"message","destination":"mail","step":"turn","reference":"sent123","at":4,"recipient":"reader","account":"sender","revision":"v1","result":"confirmed"}"""
        val signed = """{"evidence":$evidence,"signature":"${"c".repeat(86)}"}"""
        val response = """{"effectChecks":[{"evidence":$evidence,"issuer":"${"a".repeat(64)}","checkedAt":5}]}"""
        enqueue("""{"entries":[$entry]}""")
        val history = ExecutionControl(client, status) { true }.history()
        for (bad in listOf(signed.replace("message", "application"), signed.replace("turn", "other"))) {
            assertFailsWith<IllegalArgumentException> { history.checkEffect("turn", true, signed = bad) }
        }
        assertEquals(2, server.requestCount)
        enqueue(response)
        val updated = history.checkEffect("turn", true, signed = signed)
        assertEquals("sent123", updated.entries.single().effectChecks!!.single().evidence!!.reference)
        enqueue(response.replace("reader", "wrong"))
        assertFailsWith<APIError.Transport> { history.checkEffect("turn", true, signed = signed) }
        assertEquals(6, server.requestCount)
    }
}
