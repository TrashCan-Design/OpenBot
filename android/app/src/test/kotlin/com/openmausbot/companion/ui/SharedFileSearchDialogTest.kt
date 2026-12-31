package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performScrollTo
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import com.openmausbot.companion.storage.SharedFileEditJournal
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONObject
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import androidx.test.core.app.ApplicationProvider
import android.content.Context
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SharedFileSearchDialogTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun pairedOwnerSearchesAnOnlineTextFolderAndDisconnectHidesTheMatches() {
        MockWebServer().use { server ->
            val computer = "12345678-1234-1234-1234-123456789abc"
            val folder = "23456789-1234-1234-1234-123456789abc"
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                    "/.well-known/openbot/environment" -> MockResponse().setBody(
                        """{"environmentId":"search-fixture","label":"Fixture"}""")
                    "/api/shared-computers" -> MockResponse().setBody(
                        """{"computers":[{"id":"$computer","name":"Office PC","online":true,"scopes":{"folders":[{"id":"$folder","name":"Notes","fileText":true}]}}]}""")
                    "/api/owner/shared-files/search" -> MockResponse().setBody(
                        """{"matches":[{"path":"notes/a.md","line":2,"excerpt":"needle in a note"}],"truncated":false}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
            server.start()
            val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
                serverEnvironmentId = "search-fixture", serverScopes = listOf("client", "admin"),
            )
            val scene = WiringScene(connection = connection) {
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                    awaitCancellation()
                }
            }
            val showing = mutableStateOf(false)
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (showing.value) SharedFileSearchDialog(scene.session, connection.id) { showing.value = false }
                }
            }
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(20_000) { compose.runOnIdle { scene.session.status.value } == Session.Status.Live }
            compose.runOnIdle { showing.value = true }
            compose.waitUntil(20_000) { compose.onAllNodesWithText("Office PC · Notes").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("Office PC · Notes").performClick()
            compose.onNode(hasSetTextAction()).performTextInput("needle")
            compose.onNodeWithText("Search").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("notes/a.md:2").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("needle in a note").assertExists()
            compose.runOnIdle { scene.session.disconnect() }
            compose.waitUntil(5_000) { compose.onAllNodesWithText("needle in a note").fetchSemanticsNodes().isEmpty() }
            val paths = List(server.requestCount) { server.takeRequest().path }
            assertEquals(listOf("/.well-known/openbot/environment", "/.well-known/openbot/environment",
                "/api/shared-computers", "/.well-known/openbot/environment", "/api/owner/shared-files/search"), paths)
        }
    }

    @Test
    fun pairedOwnerReviewsExactEditAndRecoversAnUncertainReceiptWithoutResending() =
        recoverUncertainEdit("confirmed")

    @Test
    fun desktopReviewClearsOnlyTheReceiptAndRequiresFreshInspectionWithoutResending() =
        recoverUncertainEdit("reviewed")

    private fun recoverUncertainEdit(outcome: String) {
        MockWebServer().use { server ->
            val computer = "12345678-1234-1234-1234-123456789abc"
            val folder = "23456789-1234-1234-1234-123456789abc"
            val hash = "73ae84807534075e27cf19941a2a2be1061ad06c92287824d60d744d6dda35a7"
            val commits = AtomicInteger()
            val statuses = AtomicInteger()
            val identity = """{"environmentId":"edit-fixture","label":"Fixture"}"""
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.path == "/.well-known/openbot/environment") return MockResponse().setBody(identity)
                    if (request.path == "/api/shared-computers") return MockResponse().setBody(
                        """{"computers":[{"id":"$computer","name":"Office PC","online":true,"atomicFileReplace":true,"scopes":{"folders":[{"id":"$folder","name":"Notes","write":true,"fileText":true}]}}]}""")
                    if (request.path == "/api/owner/shared-files/search") return MockResponse().setBody(
                        """{"matches":[{"path":"notes/a.md","line":1,"excerpt":"before"}],"truncated":false}""")
                    if (request.path == "/api/owner/shared-files/edit") {
                        val body = JSONObject(request.body.readUtf8())
                        return when (body.getString("action")) {
                            "inspect" -> MockResponse().setBody(
                                """{"status":"ready","content":"before\nother\n","sha256":"$hash"}""")
                            "commit" -> {
                                commits.incrementAndGet()
                                MockResponse().setResponseCode(202).setBody(
                                    """{"operationId":"${body.getString("operationId")}","status":"uncertain"}""")
                            }
                            "status" -> {
                                statuses.incrementAndGet()
                                MockResponse().setBody(
                                    """{"operationId":"${body.getString("operationId")}","status":"$outcome"}""")
                            }
                            else -> MockResponse().setResponseCode(400)
                        }
                    }
                    return MockResponse().setResponseCode(404)
                }
            }
            server.start()
            val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
                serverEnvironmentId = "edit-fixture", serverScopes = listOf("client", "admin"),
            )
            val scene = WiringScene(connection = connection) {
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                    awaitCancellation()
                }
            }
            val showing = mutableStateOf(false)
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (showing.value) SharedFileSearchDialog(scene.session, connection.id) { showing.value = false }
                }
            }
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(20_000) { compose.runOnIdle { scene.session.status.value } == Session.Status.Live }
            compose.runOnIdle { showing.value = true }
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Office PC · Notes").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("Office PC · Notes").performClick()
            compose.onNode(hasSetTextAction()).performTextInput("before")
            compose.onNodeWithText("Search").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("notes/a.md:1").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("notes/a.md:1").performScrollTo().performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Current file").fetchSemanticsNodes().isNotEmpty() }
            compose.onAllNodes(hasSetTextAction()).get(0).performTextInput("before")
            compose.onAllNodes(hasSetTextAction()).get(1).performTextInput("after")
            compose.onNodeWithText("Review edit").performClick()
            compose.onNodeWithText("Close other editors", substring = true).assertExists()
            compose.onNodeWithText("Replace text once").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Shared-file edit receipt").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("Check result").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Shared-file search").fetchSemanticsNodes().isNotEmpty() }
            val journal = SharedFileEditJournal(ApplicationProvider.getApplicationContext<Context>())
            assertNull(runBlocking { journal.pending(connection.id) })
            val notice = compose.onNodeWithText("The write remains unconfirmed", substring = true)
            if (outcome == "reviewed") {
                notice.assertExists()
                compose.onNodeWithText("notes/a.md:1").assertDoesNotExist()
                compose.waitUntil(10_000) {
                    compose.onAllNodes(hasText("Search") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
                }
                compose.onNodeWithText("Search").performScrollTo().performClick()
                compose.waitUntil(10_000) { compose.onAllNodesWithText("notes/a.md:1").fetchSemanticsNodes().isNotEmpty() }
                notice.assertDoesNotExist()
                compose.onNodeWithText("notes/a.md:1").performScrollTo().performClick()
                compose.waitUntil(10_000) { compose.onAllNodesWithText("Current file").fetchSemanticsNodes().isNotEmpty() }
            } else notice.assertDoesNotExist()
            assertEquals(1, commits.get())
            assertEquals(1, statuses.get())
        }
    }

    @Test
    fun explicitNeverLeasedCommitWithNoReceiptRefreshesTheFileAndClearsTheLocalHold() =
        refusedCommitWithNoReceipt(409, "never_leased", true)

    @Test
    fun genericConflictKeepsTheLocalHoldWithoutCheckingStatus() = refusedCommitWithNoReceipt(409, null, false)

    @Test
    fun missingCommitKeepsTheLocalHoldWithoutCheckingStatus() = refusedCommitWithNoReceipt(404, null, false)

    private fun refusedCommitWithNoReceipt(commitStatus: Int, serverCode: String?, clearReceipt: Boolean) {
        MockWebServer().use { server ->
            val identity = """{"environmentId":"edit-refusal-fixture","label":"Fixture"}"""
            val hash = "73ae84807534075e27cf19941a2a2be1061ad06c92287824d60d744d6dda35a7"
            val inspections = AtomicInteger()
            val commits = AtomicInteger()
            val statuses = AtomicInteger()
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    if (request.path == "/.well-known/openbot/environment") return MockResponse().setBody(identity)
                    if (request.path == "/api/shared-computers") return MockResponse().setBody(
                        """{"computers":[{"id":"12345678-1234-1234-1234-123456789abc","name":"Office PC","online":true,"atomicFileReplace":true,"scopes":{"folders":[{"id":"23456789-1234-1234-1234-123456789abc","name":"Notes","write":true,"fileText":true}]}}]}""")
                    if (request.path == "/api/owner/shared-files/search") return MockResponse().setBody(
                        """{"matches":[{"path":"notes/a.md","line":1,"excerpt":"before"}],"truncated":false}""")
                    if (request.path == "/api/owner/shared-files/edit") {
                        return when (JSONObject(request.body.readUtf8()).getString("action")) {
                            "inspect" -> {
                                inspections.incrementAndGet()
                                MockResponse().setBody(
                                    """{"status":"ready","content":"before\nother\n","sha256":"$hash"}""")
                            }
                            "commit" -> {
                                commits.incrementAndGet()
                                MockResponse().setResponseCode(commitStatus).setBody(
                                    if (serverCode == null) """{"error":"unavailable"}"""
                                    else """{"error":"unavailable","code":"$serverCode"}""")
                            }
                            "status" -> {
                                statuses.incrementAndGet()
                                MockResponse().setResponseCode(404)
                            }
                            else -> MockResponse().setResponseCode(400)
                        }
                    }
                    return MockResponse().setResponseCode(404)
                }
            }
            server.start()
            val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
                serverEnvironmentId = "edit-refusal-fixture", serverScopes = listOf("client", "admin"),
            )
            val scene = WiringScene(connection = connection) {
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                    awaitCancellation()
                }
            }
            val journal = SharedFileEditJournal(ApplicationProvider.getApplicationContext<Context>())
            val showing = mutableStateOf(false)
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (showing.value) SharedFileSearchDialog(scene.session, connection.id) { showing.value = false }
                }
            }
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(20_000) { compose.runOnIdle { scene.session.status.value } == Session.Status.Live }
            compose.runOnIdle { showing.value = true }
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Office PC · Notes").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("Office PC · Notes").performClick()
            compose.onNode(hasSetTextAction()).performTextInput("before")
            compose.onNodeWithText("Search").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("notes/a.md:1").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("notes/a.md:1").performScrollTo().performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Current file").fetchSemanticsNodes().isNotEmpty() }
            compose.onAllNodes(hasSetTextAction()).get(0).performTextInput("before")
            compose.onAllNodes(hasSetTextAction()).get(1).performTextInput("after")
            compose.onNodeWithText("Review edit").performClick()
            compose.onNodeWithText("Replace text once").performClick()
            if (clearReceipt) {
                compose.waitUntil(10_000) {
                    compose.onAllNodesWithText("This edit did not start", substring = true).fetchSemanticsNodes().isNotEmpty() &&
                        inspections.get() == 2
                }
                compose.waitUntil(10_000) { compose.onAllNodesWithText("Current file").fetchSemanticsNodes().isNotEmpty() }
                compose.onNodeWithText("Review edit").assertExists()
                assertEquals(1, statuses.get())
                assertEquals(0, compose.onAllNodesWithText("Shared-file edit receipt").fetchSemanticsNodes().size)
                assertNull(runBlocking { journal.pending(connection.id) })
            } else {
                compose.waitUntil(10_000) {
                    compose.onAllNodesWithText("Shared-file edit receipt").fetchSemanticsNodes().isNotEmpty()
                }
                assertEquals(0, statuses.get())
                assertEquals(1, inspections.get())
                assertNotNull(runBlocking { journal.pending(connection.id) })
            }
            assertEquals(1, commits.get())
        }
    }
}
