package com.openmausbot.companion.core

import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlin.test.assertFalse
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class SharedFileSearchTest {
    private val server = MockWebServer()
    private val computerId = "12345678-1234-1234-1234-123456789abc"
    private val folderId = "23456789-1234-1234-1234-123456789abc"
    private lateinit var connection: Connection

    @BeforeTest
    fun setUp() {
        server.start()
        connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "shared-search-fixture", serverScopes = listOf("client", "admin"),
        )
    }

    @AfterTest
    fun close() = server.shutdown()

    private fun enqueue(body: String) {
        server.enqueue(MockResponse().setBody("""{"environmentId":"shared-search-fixture","label":"Fixture"}"""))
        server.enqueue(MockResponse().setBody(body))
    }

    private fun request(path: String, method: String) {
        val identity = server.takeRequest()
        assertEquals("/.well-known/openbot/environment", identity.path)
        assertNull(identity.getHeader("Authorization"))
        val actual = server.takeRequest()
        assertEquals(path, actual.path)
        assertEquals(method, actual.method)
        assertEquals("Bearer owner-token", actual.getHeader("Authorization"))
    }

    @Test
    fun searchesOnlyLiveSharedTextFoldersAndReturnsBoundedMatches() = runBlocking {
        val folder = """{"id":"$folderId","name":"Notes","write":true,"fileText":true}"""
        enqueue("""{"computers":[{"id":"$computerId","name":"Office PC","online":true,"atomicFileReplace":true,"scopes":{"folders":[$folder,{"id":"34567890-1234-1234-1234-123456789abc","name":"Photos","fileText":false}]}},{"id":"45678901-1234-1234-1234-123456789abc","name":"Away","online":false,"scopes":{"folders":[$folder]}}],"known":[]}""")
        enqueue("""{"matches":[{"path":"notes/a.md","line":2,"excerpt":"needle in a note"}],"truncated":false}""")
        val client = CompanionClient(connection, "owner-token")
        val listed = client.sharedTextFolders().single()
        assertEquals(listOf("Notes"), listed.scopes.folders.map { it.name })
        assertEquals(true, listed.atomicFileReplace)
        val match = SharedTextMatch("notes/a.md", 2, "needle in a note")
        assertTrue(listed.canEdit(listed.scopes.folders.single(), match))
        assertFalse(listed.copy(atomicFileReplace = false).canEdit(listed.scopes.folders.single(), match))
        assertFalse(listed.canEdit(listed.scopes.folders.single(), match.copy(path = "notes/a.png")))
        assertEquals(SharedTextMatch("notes/a.md", 2, "needle in a note"),
            client.searchSharedText(computerId, folderId, "needle").matches.single())
        request("/api/shared-computers", "GET")
        request("/api/owner/shared-files/search", "POST")
    }

    @Test
    fun refusesClientOnlySessionsBadInputsAndPrivateResultPaths() = runBlocking {
        val viewer = CompanionClient(connection.copy(serverScopes = listOf("client")), "viewer")
        assertEquals(403, assertFailsWith<APIError.Status> { viewer.sharedTextFolders() }.code)
        assertEquals(403, assertFailsWith<APIError.Status> { viewer.searchSharedText(computerId, folderId, "needle") }.code)
        val owner = CompanionClient(connection, "owner-token")
        assertFailsWith<IllegalArgumentException> { owner.searchSharedText("../private", folderId, "needle") }
        assertFailsWith<IllegalArgumentException> { owner.searchSharedText(computerId, folderId, "bad\npattern") }
        assertEquals(0, server.requestCount)
        enqueue("""{"matches":[{"path":".git/config","line":1,"excerpt":"needle"}],"truncated":false}""")
        assertFailsWith<APIError.Transport> { owner.searchSharedText(computerId, folderId, "needle") }
    }
}
