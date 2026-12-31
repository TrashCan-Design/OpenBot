package com.openmausbot.companion.core

import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNull
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

class SkillsLibraryClientTest {
    private val server = MockWebServer()
    private lateinit var connection: Connection

    @BeforeTest
    fun setUp() {
        server.start()
        connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "library-fixture", serverScopes = listOf("client", "admin"),
        )
    }

    @AfterTest
    fun close() {
        server.shutdown()
    }

    private fun enqueue(body: String) {
        server.enqueue(MockResponse().setBody("""{"environmentId":"library-fixture","label":"Fixture"}"""))
        server.enqueue(MockResponse().setBody(body))
    }

    @Test
    fun ownerReviewsCatalogAndExactSkillTextThroughBoundRoutes() = runBlocking {
        enqueue("""{"skills":[{"name":"review-orders","description":"Check orders","source":"local-import","enabled":false,"everyBot":false,"tags":["orders"],"version":null,"importedAt":"2026-12-29T00:00:00Z","warnings":[],"assignedBots":[{"id":"bot-one","name":"One"}]}]}""")
        enqueue("""{"text":"---\nname: review-orders\n---\nCheck orders."}""")
        val client = CompanionClient(connection, "owner-token")
        val listed = client.librarySkills()
        assertEquals(listOf("review-orders"), listed.map { it.name })
        assertEquals("One", listed.single().assignedBots.single().name)
        assertEquals("---\nname: review-orders\n---\nCheck orders.", client.librarySkillText(listed.single().name))
        for (path in listOf("/api/skills-library", "/api/skills-library/review-orders")) {
            val identity = server.takeRequest()
            assertEquals("/.well-known/openbot/environment", identity.path)
            assertNull(identity.getHeader("Authorization"))
            val request = server.takeRequest()
            assertEquals(path, request.path)
            assertEquals("Bearer owner-token", request.getHeader("Authorization"))
        }
    }

    @Test
    fun clientScopeAndInvalidSkillNamesSendNoRequest() = runBlocking {
        val viewer = CompanionClient(connection.copy(serverScopes = listOf("client")), "viewer-token")
        assertEquals(403, assertFailsWith<APIError.Status> { viewer.librarySkills() }.code)
        assertEquals(403, assertFailsWith<APIError.Status> { viewer.librarySkillText("review-orders") }.code)
        assertFailsWith<IllegalArgumentException> { CompanionClient(connection, "owner-token").librarySkillText("../secrets") }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun rejectsUnverifiableCatalog() = runBlocking {
        enqueue("""{"skills":[{"name":"../secret","description":"Bad","source":"local-import","enabled":false,"everyBot":false,"tags":[],"version":null,"importedAt":"2026-12-29T00:00:00Z","warnings":[],"assignedBots":[]}]}""")
        assertFailsWith<APIError.Transport> { CompanionClient(connection, "owner-token").librarySkills() }
    }
}
