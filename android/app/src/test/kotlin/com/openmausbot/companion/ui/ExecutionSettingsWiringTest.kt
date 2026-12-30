package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import com.openmausbot.companion.core.CompanionJson
import com.openmausbot.companion.core.Connection
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlinx.serialization.json.jsonObject
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ExecutionSettingsWiringTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val status = """{"revision":7,"primary":"online","queued":2,"active":false,"uncertain":["step-1"],
                "policy":{"paused":false,"agyEnabled":false,"executionMinutes":60,"queueMinutes":1440,
                "approvalMinutes":15,"graceMinutes":5,"disconnectMinutes":2,"retentionMinutes":1440}}"""

    private fun mount(server: MockWebServer, initial: String, vararg responses: String) {
        server.start()
        val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
            name = "Main",
            serverEnvironmentId = "test-server",
            serverScopes = listOf("admin", "client"),
        )
        for (body in listOf("""{"serverExecution":true}""", initial, *responses)) {
            server.enqueue(MockResponse().setBody("""{"environmentId":"test-server","label":"Main"}"""))
            server.enqueue(MockResponse().setBody(body))
        }
        val scene = WiringScene(connection = connection)
        compose.setContent {
            CompanionTheme(darkTheme = false) {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    ExecutionSettings(scene.session, connection.id, connection.name)
                }
            }
        }
        awaitText("Primary laptop online")
    }

    @Test
    fun historyRefusalClearsOwnerSettingsIncludingOpenStepDetails() {
        MockWebServer().use { server ->
            mount(server, status)
            tap("Settings")
            awaitText("Release this slot")
            server.enqueue(MockResponse().setBody("""{"environmentId":"test-server","label":"Main"}"""))
            server.enqueue(MockResponse().setResponseCode(403))
            tap("Execution history")
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Primary laptop online").fetchSemanticsNodes().isEmpty() }
            compose.onNodeWithText("Release this slot").assertDoesNotExist()
            assertEquals(6, server.requestCount)
        }
    }

    @Test
    fun pairedOwnerCanPauseNewTasksAndMustConfirmBeforeReleasingAnInterruptedStep() {
        MockWebServer().use { server ->
            val paused = status.replace("\"paused\":false", "\"paused\":true").replace("\"revision\":7", "\"revision\":8")
            mount(server, status, paused)
            compose.onNodeWithText("Settings").performScrollTo().performClick()
            compose.onNodeWithText("Release this slot").performScrollTo().assertIsNotEnabled()
            compose.onNodeWithText("I verified that this task has stopped.").performScrollTo().performClick()
            compose.onNodeWithText("Release this slot").assertIsEnabled()
            compose.onNodeWithText("Pause new server tasks").performScrollTo().performClick()
            compose.onNodeWithText("Release this slot").assertIsNotEnabled()
            compose.onNodeWithText("Save").performScrollTo().performClick()
            awaitText("New server tasks are paused.")
            compose.onNodeWithText("Release this slot").assertIsNotEnabled()
            assertEquals(6, server.requestCount)
            val requests = List(6) { assertNotNull(server.takeRequest(2, TimeUnit.SECONDS)) }
            assertEquals("PUT", requests.last().method)
            assertEquals("/api/execution", requests.last().path)
            val body = CompanionJson.parseToJsonElement(requests.last().body.readUtf8()).jsonObject
            assertEquals("7", body["revision"].toString())
            assertEquals("true", body.getValue("policy").jsonObject["paused"].toString())
        }
    }


    private val revision = "9b680537-d0e5-4cde-a8d9-12eff37131a3"
    private val old = """{"id":"1afc75fa-1952-42d9-9f26-f85fbe704d59","current":false,"label":"Old","expiresAt":9999999999999}"""
    private val here = """{"id":"53e432d6-fec1-4466-a24b-a4354b1e69d6","current":true,"label":"Here","expiresAt":9999999999999}"""
    private val linked = """{"revision":"$revision","environmentId":"test-server","canInitialize":false,"linked":true,"devices":[$here,$old]}"""

    @Test
    fun ownerCanReviewStepPlacementDeadlineAndRecoveryEvidenceWithoutReleasing() {
        MockWebServer().use { server ->
            mount(server, status.dropLast(1) + ""","steps":[
                {"id":"step-1","kind":"agy","executor":"second","state":"uncertain","started":1000},
                {"id":"step-2","kind":"turn","executor":"laptop","state":"approval","deadline":3000,"threadId":"project","runId":"daily"},
                {"id":"step-3","kind":"helper","executor":"main","state":"offlineRequired","deadline":5000}
            ]}""")
            tap("Task details")
            awaitText("AGY task · Second server")
            awaitText("Stop unconfirmed")
            awaitText("Bot turn · Primary laptop")
            awaitText("Conversation · project")
            awaitText("Routine run · daily")
            awaitText("Waiting for approval")
            awaitText("Waiting for the primary laptop to go offline")
            compose.onNodeWithText("Started ·", substring = true).assertExists()
            assertEquals(2, compose.onAllNodesWithText("Deadline ·", substring = true).fetchSemanticsNodes().size)
            tap("Task details")
            tap("Settings")
            awaitText("Stop unconfirmed")
            compose.onNodeWithText("Release this slot").performScrollTo().assertIsNotEnabled()
            assertEquals(4, server.requestCount)
        }
    }

    @Test
    fun interruptedDesktopReleaseRequiresASecondReviewOfTheActionReceipts() {
        MockWebServer().use { server ->
            val action = """{"operation":"desktop-1","tool":"click","authorizedAt":1000,"result":"unverified"}"""
            val step = """{"id":"step-1","kind":"turn","executor":"laptop","state":"uncertain","started":1000,"desktopActions":[$action]}"""
            val initial = status.dropLast(1) + ""","steps":[$step]}"""
            mount(server, initial, status.replace("""["step-1"]""", "[]"))
            tap("Settings")
            awaitText("Recent shared desktop actions")
            compose.waitUntil(10_000) {
                compose.onAllNodesWithText("click · Authorized ", substring = true).fetchSemanticsNodes().isNotEmpty()
            }
            tap("I verified that this task has stopped.")
            tap("Release this slot")
            awaitText("Release this slot?")
            assertEquals(4, server.requestCount)
            compose.onNodeWithText("Cancel").performClick()
            assertEquals(4, server.requestCount)
            tap("Release this slot")
            val buttons = compose.onAllNodesWithText("Release this slot")
            buttons[buttons.fetchSemanticsNodes().lastIndex].performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Release this slot").fetchSemanticsNodes().isEmpty() }
            assertEquals(6, server.requestCount)
            val requests = List(6) { assertNotNull(server.takeRequest(2, TimeUnit.SECONDS)) }
            assertEquals("/api/execution/reconcile", requests.last().path)
            assertEquals("POST", requests.last().method)
        }
    }

    @Test
    fun lostReleaseResponseNeedsAReadOnlyRefreshBeforeAnotherDecision() {
        MockWebServer().use { server ->
            mount(server, status)
            server.enqueue(MockResponse().setBody("""{"environmentId":"test-server","label":"Main"}"""))
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            server.enqueue(MockResponse().setBody("""{"environmentId":"test-server","label":"Main"}"""))
            server.enqueue(MockResponse().setBody(status))
            tap("Settings")
            tap("I verified that this task has stopped.")
            tap("Release this slot")
            val buttons = compose.onAllNodesWithText("Release this slot")
            buttons[buttons.fetchSemanticsNodes().lastIndex].performClick()
            awaitText("The release result is unconfirmed. Refresh server execution before trying again.")
            compose.onNodeWithText("Release this slot").assertIsNotEnabled()
            tap("Refresh")
            compose.waitUntil(10_000) {
                server.requestCount >= 8 && compose.onAllNodes(hasText("Refresh") and isEnabled())
                    .fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNodeWithText("The release result is unconfirmed. Refresh server execution before trying again.").assertDoesNotExist()
            compose.onNodeWithText("Release this slot").assertIsNotEnabled()
            assertEquals(8, server.requestCount)
        }
    }

    @Test
    fun laptopDisplaysBusyReasonAndNumberOfConcurrentTasks() {
        MockWebServer().use { server ->
            mount(server, status.dropLast(1) + ""","laptop":{"state":"busy","active":3}}""")
            awaitText("The primary laptop is busy. New tasks will wait.")
            awaitText("Running on laptop 3 · Queued 2")
            assertEquals(4, server.requestCount)
        }
    }

    @Test
    fun editingALinkCodeInvalidatesApprovalAndClosingDiscardsTheDraft() {
        MockWebServer().use { server ->
            mount(server, status, linked, linked)
            tap("Linked devices")
            awaitText("Link device")
            compose.onNodeWithText("Link device").assertIsNotEnabled()
            compose.onNode(hasSetTextAction()).performScrollTo().performTextReplacement("ABCD-EFGH-JKLM")
            tap("I can see this code on my own device.")
            compose.onNodeWithText("Link device").assertIsEnabled()
            compose.onNode(hasSetTextAction()).performTextReplacement("ABCD-EFGH-JKLN")
            compose.onNodeWithText("Link device").assertIsNotEnabled()
            tap("Linked devices")
            tap("Linked devices")
            awaitText("Link device")
            compose.onNodeWithText("I can see this code on my own device.").assertIsNotEnabled()
            assertEquals(8, server.requestCount)
        }
    }

    @Test
    fun onlyConfirmedSelectionTransfersAndChangingItClearsConfirmation() {
        MockWebServer().use { server ->
            val chosen = "5c53bdaa-ab87-41c7-821f-2517bf44a50c"
            val item = """{"text":"Move this message","id":"$chosen","revision":"$revision","groupName":"Room","threadTitle":"Plan","at":9999999999999,"status":"pending","transferable":true}"""
            val blocked = item.replace(chosen, revision).replace("Move this message", "Check delivery")
                .replace("pending", "uncertain").replace("true", "false")
            val preview = """{"hidden":2,"scheduleRevision":"${"d".repeat(64)}","schedules":[$item,$blocked]}"""
            mount(server, status, linked, preview, linked.replace(",$old", ""))
            tap("Linked devices")
            awaitText("Review and remove")
            tap("Review and remove")
            awaitText("Remove device")
            awaitText("Messages you cannot view or transfer · 2")
            compose.onNodeWithText("Check delivery").assertIsNotEnabled()
            val confirm = "Sign out Old · 1afc75fa and apply my selection."
            tap(confirm)
            compose.onNodeWithText("Remove device").assertIsEnabled()
            tap("Move this message")
            compose.onNodeWithText("Remove device").assertIsNotEnabled()
            tap(confirm)
            tap("Remove device")
            awaitText("This device")
            assertEquals(10, server.requestCount)
            val revoke = List(10) { assertNotNull(server.takeRequest(2, TimeUnit.SECONDS)) }.last()
            assertEquals("/api/owner-devices", revoke.path)
            val body = CompanionJson.parseToJsonElement(revoke.body.readUtf8()).jsonObject
            assertEquals(CompanionJson.parseToJsonElement("""[{"id":"$chosen","revision":"$revision"}]"""), body["transfer"])
        }
    }

    private fun tap(text: String) {
        compose.onNodeWithText(text).performScrollTo().performClick()
    }

    private fun awaitText(text: String) {
        compose.waitUntil(10_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }
}
