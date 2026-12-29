package com.openmausbot.companion.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import kotlin.test.assertEquals
import kotlin.test.assertNull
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
class UsageDialogTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun ownerCanChangeUsageGroupingWithoutSavingTheReportOnThePhone() {
        MockWebServer().use { server ->
            server.start()
            val connection = requireNotNull(Connection.parse(server.url("/").toString())).copy(
                serverEnvironmentId = "usage-fixture", serverScopes = listOf("client", "admin"),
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
                    if (showDialog.value) UsageDialog(scene.session, connection.id) {}
                }
            }
            server.enqueue(MockResponse().setBody("""{"environmentId":"usage-fixture","label":"Fixture"}"""))
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(20_000) { compose.runOnIdle { scene.session.status.value } == Session.Status.Live }
            fun enqueue(grouping: String, label: String) {
                server.enqueue(MockResponse().setBody("""{"environmentId":"usage-fixture","label":"Fixture"}"""))
                val group = """{"key":"$grouping:one","label":"$label","turns":2,"input":120,"output":40,"cachedInput":10,"costUsd":0.02,"estimatedUsd":null,"unpriced":1,"billableUsd":null}"""
                server.enqueue(MockResponse().setBody("""{"from":"2026-12-01T00:00:00.000Z","to":"2026-12-29T00:00:00.000Z","groupBy":"$grouping","groups":[$group],"total":$group}"""))
            }
            enqueue("bot", "One")
            enqueue("day", "2026-12-29")
            compose.runOnIdle { showDialog.value = true }
            compose.waitForIdle()
            compose.waitUntil(5_000) {
                compose.onAllNodesWithText("One").fetchSemanticsNodes().isNotEmpty()
            }
            assertEquals(2, compose.onAllNodesWithText("2 turns · 120 input · 40 output").fetchSemanticsNodes().size)
            compose.onNodeWithText("Days").performClick()
            compose.waitUntil(5_000) {
                compose.onAllNodesWithText("2026-12-29").fetchSemanticsNodes().isNotEmpty()
            }
            val streamIdentity = server.takeRequest()
            assertEquals("/.well-known/openbot/environment", streamIdentity.path)
            assertNull(streamIdentity.getHeader("Authorization"))
            val firstIdentity = server.takeRequest()
            assertEquals("/.well-known/openbot/environment", firstIdentity.path)
            assertNull(firstIdentity.getHeader("Authorization"))
            assertEquals("/api/usage?groupBy=bot", server.takeRequest().path)
            val secondIdentity = server.takeRequest()
            assertNull(secondIdentity.getHeader("Authorization"))
            assertEquals("/api/usage?groupBy=day", server.takeRequest().path)
            compose.runOnIdle { scene.session.disconnect() }
            compose.waitUntil(5_000) {
                compose.onAllNodesWithText("2026-12-29").fetchSemanticsNodes().isEmpty()
            }
        }
    }
}
