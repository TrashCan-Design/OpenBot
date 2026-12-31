package com.openmausbot.companion.core

import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class SharedFileEditTest {
    private val server = MockWebServer()
    private val target = SharedFileTarget(
        "12345678-1234-1234-1234-123456789abc",
        "23456789-1234-1234-1234-123456789abc",
        "notes/a.md",
    )
    private val operationId = "34567890-1234-1234-1234-123456789abc"
    private val hash = "73ae84807534075e27cf19941a2a2be1061ad06c92287824d60d744d6dda35a7"
    private lateinit var client: CompanionClient

    @BeforeTest
    fun setUp() {
        server.start()
        val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "shared-edit-fixture", serverScopes = listOf("client", "admin"),
        )
        client = CompanionClient(connection, "owner-token")
    }

    @AfterTest
    fun close() = server.shutdown()

    private fun enqueue(body: String, status: Int = 200) {
        server.enqueue(MockResponse().setBody("""{"environmentId":"shared-edit-fixture","label":"Fixture"}"""))
        server.enqueue(MockResponse().setResponseCode(status).setBody(body))
    }

    @Test
    fun inspectsCommitsOnceAndChecksSavedOutcome() = runBlocking {
        enqueue("""{"status":"ready","content":"before\nother\n","sha256":"$hash"}""")
        enqueue("""{"operationId":"$operationId","status":"uncertain"}""", 202)
        enqueue("""{"operationId":"$operationId","status":"confirmed"}""")
        val inspected = client.inspectSharedFile(target)
        assertTrue(inspected.canReplace("before", "after"))
        assertEquals("uncertain", client.commitSharedFileEdit(operationId, target, inspected, "before", "after").status)
        assertEquals("confirmed", client.sharedFileEditStatus(operationId).status)
        val requests = List(3) {
            assertEquals("/.well-known/openbot/environment", server.takeRequest().path)
            server.takeRequest()
        }
        assertTrue(requests.all { it.path == "/api/owner/shared-files/edit" && it.method == "POST" &&
            it.getHeader("Authorization") == "Bearer owner-token" })
        assertTrue(requests[0].body.readUtf8().contains("\"action\":\"inspect\""))
        val committed = requests[1].body.readUtf8()
        assertTrue(committed.contains("\"operationId\":\"$operationId\""))
        assertTrue(committed.contains("\"baseSha256\":\"$hash\""))
        assertTrue(committed.contains("\"confirmed\":true"))
        assertTrue(requests[2].body.readUtf8().contains("\"action\":\"status\""))
    }

    @Test
    fun reviewedRequiresAMatchingCompletedStatusCheck() = runBlocking {
        val reviewed = """{"operationId":"$operationId","status":"reviewed"}"""
        val inspection = SharedFileInspection("ready", "before\nother\n", hash)
        enqueue(reviewed)
        assertFailsWith<APIError.Transport> {
            client.commitSharedFileEdit(operationId, target, inspection, "before", "after")
        }
        enqueue(reviewed, 202)
        assertFailsWith<APIError.Transport> { client.sharedFileEditStatus(operationId) }
        enqueue(reviewed.replace(operationId, "00000000-1234-1234-1234-123456789abc"))
        assertFailsWith<APIError.Transport> { client.sharedFileEditStatus(operationId) }
        enqueue(reviewed)
        assertEquals(SharedFileEditReceipt(operationId, "reviewed"), client.sharedFileEditStatus(operationId))
        assertEquals(8, server.requestCount)
    }

    @Test
    fun rejectsUnsafeTargetsAndAmbiguousEditsBeforeSending() = runBlocking {
        val inspected = SharedFileInspection("ready", "same same", "6055d4500128a28cc17c933d998acea604428a52f688f8455b34985260da1a51")
        assertFailsWith<IllegalArgumentException> {
            client.inspectSharedFile(target.copy(path = ".git/config"))
        }
        assertFailsWith<IllegalArgumentException> {
            client.inspectSharedFile(target.copy(path = "notes/photo.png"))
        }
        assertFailsWith<IllegalArgumentException> {
            client.commitSharedFileEdit(operationId, target, inspected, "same", "new")
        }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun rejectsMismatchedReceiptAndUnverifiedInspection() = runBlocking {
        enqueue("""{"status":"ready","content":"first","sha256":"wrong"}""")
        assertFailsWith<APIError.Transport> { client.inspectSharedFile(target) }
        enqueue("""{"operationId":"00000000-1234-1234-1234-123456789abc","status":"confirmed"}""")
        assertFailsWith<APIError.Transport> { client.sharedFileEditStatus(operationId) }
    }
}
