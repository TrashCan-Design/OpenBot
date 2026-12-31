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
import okio.Buffer

class OwnerReadViewsTest {
    private val server = MockWebServer()
    private lateinit var connection: Connection
    private val packageId = "12345678-1234-1234-1234-123456789abc"
    private val packageEntry = """{"packageId":"$packageId","name":"Operations","tagline":"Team workflows","kind":"team","publisher":{"name":"Example","organizationId":"$packageId","self":false},"release":{"version":"1.0.0","notes":"Review before use"},"contents":{"bots":2,"skills":1,"rooms":1,"routines":1,"connections":0,"presets":0,"botNames":[]},"blob":"ready"}"""

    @BeforeTest
    fun setUp() {
        server.start()
        connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "read-fixture", serverScopes = listOf("client", "admin"),
        )
    }

    @AfterTest
    fun close() = server.shutdown()

    private fun enqueue(response: MockResponse) {
        server.enqueue(MockResponse().setBody("""{"environmentId":"read-fixture","label":"Fixture"}"""))
        server.enqueue(response)
    }

    private fun request(path: String) {
        val identity = server.takeRequest()
        assertEquals("/.well-known/openbot/environment", identity.path)
        assertNull(identity.getHeader("Authorization"))
        val actual = server.takeRequest()
        assertEquals(path, actual.path)
        assertEquals("Bearer owner-token", actual.getHeader("Authorization"))
    }

    @Test
    fun ownerReviewsTheCatalogAndPackageWithoutApplyingIt() = runBlocking {
        enqueue(MockResponse().setBody("""{"organization":{"id":"$packageId","name":"Example"},"packages":[$packageEntry]}"""))
        enqueue(MockResponse().setBody("""{"package":$packageEntry,"document":{"format":"openmaus.package","version":2,"package":{"name":"Operations","summary":"Runs careful workflows","notes":"Review before use","category":"Operations","license":"MIT","outcomes":["Audit orders"]}}}"""))
        val client = CompanionClient(connection, "owner-token")
        assertEquals("Operations", client.organizationLibrary().packages.single().name)
        assertEquals("Audit orders", client.organizationPackage(packageId).document.details.outcomes.single())
        request("/api/org-library")
        request("/api/org-library/packages/$packageId")
        assertEquals(4, server.requestCount)
    }

    @Test
    fun ownerListsReadyChartsAndVerifiesTheImage() = runBlocking {
        enqueue(MockResponse().setBody("""{"sheet":{"version":1,"botId":"bot-one","cards":[{"id":"c_1","kind":"chart","title":"Revenue","status":"ready","result":"c_1","rowCount":12},{"id":"c_2","kind":"chart","title":"Pending","status":"running"},{"id":"c_3","kind":"table","title":"Rows","status":"ready"}],"sources":[],"updatedAt":"now"},"tables":[]}"""))
        val png = byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10, 1, 2)
        enqueue(MockResponse().setHeader("Content-Type", "image/png").setBody(Buffer().write(png)))
        val client = CompanionClient(connection, "owner-token")
        assertEquals(listOf(SavedDataChart("c_1", "Revenue", 12)), client.savedDataCharts("bot-one"))
        assertEquals(png.toList(), client.savedDataChartImage("bot-one", "c_1").toList())
        request("/api/bots/bot-one/data")
        request("/api/bots/bot-one/data/cards/c_1/image?width=720")
    }

    @Test
    fun invalidIdsAndClientOnlySessionsNeverReachTheReadRoutes() = runBlocking {
        val owner = CompanionClient(connection, "owner-token")
        val viewer = CompanionClient(connection.copy(serverScopes = listOf("client")), "client-token")
        assertEquals(403, assertFailsWith<APIError.Status> { viewer.organizationLibrary() }.code)
        assertEquals(403, assertFailsWith<APIError.Status> { viewer.savedDataCharts("bot-one") }.code)
        assertFailsWith<IllegalArgumentException> { owner.organizationPackage("../secrets") }
        assertFailsWith<IllegalArgumentException> { owner.savedDataChartImage("bot-one", "../secrets") }
        assertEquals(0, server.requestCount)
    }

    @Test
    fun mismatchedDataAndInvalidCatalogAreRejected() = runBlocking {
        enqueue(MockResponse().setBody("""{"organization":null,"packages":[$packageEntry]}"""))
        assertFailsWith<APIError.Transport> { CompanionClient(connection, "owner-token").organizationLibrary() }
        enqueue(MockResponse().setBody("""{"sheet":{"botId":"other","cards":[]}}"""))
        assertFailsWith<APIError.Transport> { CompanionClient(connection, "owner-token").savedDataCharts("bot-one") }
    }
}
