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

class UsageClientTest {
    private val server = MockWebServer()
    private lateinit var connection: Connection
    private val group = """{"key":"bot:one","label":"One","turns":2,"input":120,"output":40,"cachedInput":10,"costUsd":0.02,"estimatedUsd":null,"unpriced":1,"billableUsd":null}"""

    @BeforeTest
    fun setUp() {
        server.start()
        connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "usage-fixture", serverScopes = listOf("client", "admin"),
        )
    }

    @AfterTest
    fun close() {
        server.shutdown()
    }

    private fun enqueue(response: String) {
        server.enqueue(MockResponse().setBody("""{"environmentId":"usage-fixture","label":"Fixture"}"""))
        server.enqueue(MockResponse().setBody(response))
    }

    @Test
    fun ownerReadsSummaryWithoutSendingTokenToIdentityProbe() = runBlocking {
        enqueue("""{"from":"2026-12-01T00:00:00.000Z","to":"2026-12-29T00:00:00.000Z","groupBy":"bot","groups":[$group],"total":$group,"budget":null}""")
        val report = CompanionClient(connection, "phone-token").usage(UsageGrouping.BOT)
        assertEquals(2, report.total.turns)
        assertEquals(1, report.groups.size)
        val identity = server.takeRequest()
        assertEquals("/.well-known/openbot/environment", identity.path)
        assertNull(identity.getHeader("Authorization"))
        val request = server.takeRequest()
        assertEquals("/api/usage?groupBy=bot", request.path)
        assertEquals("Bearer phone-token", request.getHeader("Authorization"))
    }

    @Test
    fun viewerCannotRequestUsageAndMismatchedGroupingIsRefused() = runBlocking {
        val viewer = CompanionClient(connection.copy(serverScopes = listOf("client")), "viewer-token")
        assertEquals(403, assertFailsWith<APIError.Status> { viewer.usage(UsageGrouping.BOT) }.code)
        assertEquals(0, server.requestCount)
        enqueue("""{"from":"2026-12-01T00:00:00.000Z","to":"2026-12-29T00:00:00.000Z","groupBy":"user","groups":[$group],"total":$group}""")
        assertFailsWith<APIError.Transport> { CompanionClient(connection, "phone-token").usage(UsageGrouping.BOT) }
        assertEquals("/.well-known/openbot/environment", server.takeRequest().path)
        assertEquals("/api/usage?groupBy=bot", server.takeRequest().path)
        assertNull(server.takeRequest(100, java.util.concurrent.TimeUnit.MILLISECONDS))
    }
}
