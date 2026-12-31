package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performClick
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import kotlin.test.assertEquals
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SkillsLibraryDialogTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun enablementRequiresSeparateConfirmationAfterReview() {
        MockWebServer().use { server ->
            server.start()
            val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
                serverEnvironmentId = "library-fixture", serverScopes = listOf("client", "admin"),
            )
            val scene = WiringScene(connection = connection) {
                flow {
                    emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
                    awaitCancellation()
                }
            }
            val showDialog = mutableStateOf(false)
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (showDialog.value) SkillsLibraryDialog(scene.session, connection.id) {}
                }
            }
            val identity = """{"environmentId":"library-fixture","label":"Fixture"}"""
            server.enqueue(MockResponse().setBody(identity))
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(20_000) { compose.runOnIdle { scene.session.status.value } == Session.Status.Live }
            server.enqueue(MockResponse().setBody(identity))
            val skill = """{"name":"review-orders","description":"Check orders","source":"local-import","enabled":false,"everyBot":false,"tags":["orders"],"version":null,"importedAt":"2026-12-29T00:00:00Z","warnings":[],"assignedBots":[]}"""
            val revision = "a".repeat(64)
            server.enqueue(MockResponse().setBody("""{"skills":[$skill]}"""))
            server.enqueue(MockResponse().setBody(identity))
            server.enqueue(MockResponse().setBody("""{"text":"Check every order.","review":{"revision":"$revision","skill":$skill}}"""))
            compose.runOnIdle { showDialog.value = true }
            compose.waitForIdle()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("review-orders").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("review-orders").performClick()
            compose.waitUntil(5_000) { compose.onAllNodesWithText("Check every order.").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("Disabled").assertExists()
            assertEquals("/.well-known/openbot/environment", server.takeRequest().path)
            assertEquals("/.well-known/openbot/environment", server.takeRequest().path)
            assertEquals("/api/skills-library", server.takeRequest().path)
            assertEquals("/.well-known/openbot/environment", server.takeRequest().path)
            assertEquals("/api/skills-library/review-orders", server.takeRequest().path)
            compose.onNodeWithText("Enable skill").performScrollTo().performClick()
            compose.onNodeWithText("Cancel").performScrollTo().performClick()
            assertEquals(5, server.requestCount)
            server.enqueue(MockResponse().setBody(identity))
            server.enqueue(MockResponse().setBody("""{"name":"review-orders","enabled":true}"""))
            compose.onNodeWithText("Enable skill").performScrollTo().performClick()
            compose.onNodeWithText("Confirm change").performScrollTo().performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Enabled").fetchSemanticsNodes().isNotEmpty() }
            server.takeRequest()
            val update = server.takeRequest()
            assertEquals("PATCH", update.method)
            assertEquals("/api/skills-library/review-orders", update.path)
            assertEquals(true, update.body.readUtf8().contains(revision))
            compose.runOnIdle { scene.session.disconnect() }
            compose.waitUntil(5_000) {
                compose.onAllNodesWithText("Check every order.").fetchSemanticsNodes().isEmpty()
            }
        }
    }
}
