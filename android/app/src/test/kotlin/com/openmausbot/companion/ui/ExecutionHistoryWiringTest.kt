package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasScrollToIndexAction
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import kotlin.test.assertEquals
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h640dp-mdpi")
@OptIn(ExperimentalTestApi::class)
class ExecutionHistoryWiringTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>(
        effectContext = object : MotionDurationScale { override val scaleFactor = 0f },
    )

    private fun awaitText(text: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test
    fun historyAndChecksAreExplicitAndLeaveInterruptedWorkAlone() {
        MockWebServer().use { server ->
            server.start()
            val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
                name = "Main", serverEnvironmentId = "test-server", serverScopes = listOf("admin", "client"),
            )
            val status = """{"revision":7,"primary":"online","queued":0,"active":false,"uncertain":["turn"],
                "policy":{"paused":false,"agyEnabled":false,"executionMinutes":60,"queueMinutes":1440,
                "approvalMinutes":15,"graceMinutes":5,"disconnectMinutes":2,"retentionMinutes":1440}}"""
            val commit = "a".repeat(40)
            val check = """{"repository":"owner/example","branch":"main","expected":"$commit","observed":null,"checkedAt":3}"""
            val action = """{"operation":"op1","tool":"click","authorizedAt":2,"result":"unverified"}"""
            val actions = List(5) { action.replace("op1", "op$it") }.joinToString()
            val target = """{"kind":"deployment","repository":"owner/example","reference":"9","source":"main","target":"stage","expected":"$commit"}"""
            val pending = """{"request":$target,"observed":null,"state":"unknown","checkedAt":5}"""
            val verified = """{"request":$target,"observed":"$commit","state":"success","checkedAt":6}"""
            val entry = """{"id":"turn","threadId":"chat-1","kind":"turn","executor":"laptop","state":"uncertain","ready":1,"started":2,"desktopActions":[$actions],"branchChecks":[$check],"effectChecks":[$pending]}"""
            val result = check.replace("null", "\"$commit\"")
            for (body in listOf("""{"serverExecution":true}""", status, """{"entries":[$entry]}""", """{"branchChecks":[$result]}""", """{"effectChecks":[$verified]}""")) {
                server.enqueue(MockResponse().setBody("""{"environmentId":"test-server","label":"Main"}"""))
                server.enqueue(MockResponse().setBody(body))
            }
            var opened: String? = null
            val scene = WiringScene(connection = connection) {
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                    awaitCancellation()
                }
            }
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        ExecutionSettings(scene.session, connection.id, connection.name) { opened = it }
                    }
                }
            }
            awaitText("Execution history")
            assertEquals(4, server.requestCount)
            compose.onNodeWithText("Execution history").performScrollTo().performClick()
            awaitText("Recent shared desktop actions")
            compose.onNode(hasScrollToIndexAction()).performScrollTo()
            assertEquals(5, compose.onAllNodesWithText("No result received", substring = true).fetchSemanticsNodes().size)
            awaitText("Check a public GitHub branch")
            compose.onNodeWithText("Check a public GitHub branch").performScrollTo().assertIsDisplayed().performClick()
            awaitText("Check on GitHub")
            compose.onNodeWithText("Checking sends", substring = true).assertExists()
            assertEquals(6, server.requestCount)
            compose.onNodeWithText("Check on GitHub").assertIsDisplayed().performClick()
            awaitText("Branch matched")
            compose.onNodeWithText("Branch matched").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("Stop unconfirmed").assertExists()
            assertEquals(8, server.requestCount)
            val request = List(8) { server.takeRequest() }.last()
            assertEquals("POST", request.method)
            assertEquals("/api/execution/history", request.path)
            compose.onNodeWithText("Check an external result").performScrollTo().performClick()
            awaitText("Check on GitHub")
            compose.onNodeWithText("Deployment ▾").assertExists()
            assertEquals(8, server.requestCount)
            compose.onNodeWithText("Check on GitHub").assertIsDisplayed().performClick()
            awaitText("Revision matched")
            compose.onNodeWithText("Revision matched").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("Branch matched").assertExists()
            compose.onNodeWithText("Stop unconfirmed").assertExists()
            assertEquals(10, server.requestCount)
            server.takeRequest()
            val post = server.takeRequest()
            assertEquals("POST", post.method)
            assertEquals("/api/execution/history", post.path)
            assertEquals(true, post.body.readUtf8().contains(target))
            compose.onNodeWithText("Open thread").assertDoesNotExist()
            server.enqueue(MockResponse().setBody("""{"environmentId":"test-server","label":"Main"}"""))
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(20_000) { compose.runOnIdle { scene.session.status.value } == Session.Status.Live }
            awaitText("Open thread")
            compose.onNodeWithText("Open thread").performScrollTo().performClick()
            compose.runOnIdle { assertEquals("chat-1", opened) }
        }
    }
}
