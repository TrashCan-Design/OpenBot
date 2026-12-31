package com.openmausbot.companion.ui

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.Connection
import com.openmausbot.companion.core.Frame
import com.openmausbot.companion.core.ModelSelection
import com.openmausbot.companion.core.Session
import com.openmausbot.companion.core.StreamFrame
import java.io.ByteArrayOutputStream
import kotlin.test.assertEquals
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.flow
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class OwnerReadDialogsTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private fun connection(server: MockWebServer) =
        requireNotNull(Connection.parse(server.url("/").toString())).copy(
            serverEnvironmentId = "owner-read-fixture", serverScopes = listOf("client", "admin"),
        )

    private fun scene(connection: Connection) = WiringScene(connection = connection) {
        flow {
            emit(StreamFrame(Frame.Hello(cursor = "s:1", resumed = true), seq = 1))
            awaitCancellation()
        }
    }

    private fun identity() = MockResponse().setBody("""{"environmentId":"owner-read-fixture","label":"Fixture"}""")

    @Test
    fun ownerReviewsOrganizationPackageThenDisconnectHidesIt() {
        MockWebServer().use { server ->
            server.start()
            val bound = connection(server)
            val scene = scene(bound)
            val showing = mutableStateOf(false)
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (showing.value) OrganizationLibraryDialog(scene.session, bound.id) { showing.value = false }
                }
            }
            server.enqueue(identity())
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(20_000) { compose.runOnIdle { scene.session.status.value } == Session.Status.Live }
            val id = "12345678-1234-1234-1234-123456789abc"
            val entry = """{"packageId":"$id","name":"Operations","tagline":"Team workflows","kind":"team","publisher":{"name":"Example"},"release":{"version":"1.0.0","notes":"Review first"},"contents":{"bots":2,"skills":1,"rooms":1,"routines":1,"connections":0},"blob":"ready"}"""
            server.enqueue(identity())
            server.enqueue(MockResponse().setBody("""{"organization":{"id":"$id","name":"Example"},"packages":[$entry]}"""))
            server.enqueue(identity())
            server.enqueue(MockResponse().setBody("""{"package":$entry,"document":{"package":{"name":"Operations","summary":"Run careful workflows","category":"Operations","license":"MIT","outcomes":["Audit orders"]}}}"""))
            compose.runOnIdle { showing.value = true }
            compose.waitUntil(20_000) { compose.onAllNodesWithText("Operations").fetchSemanticsNodes().isNotEmpty() ||
                compose.onAllNodesWithText("Could not load the organization library. Check the connection and try again.").fetchSemanticsNodes().isNotEmpty() }
            assertEquals(0, compose.onAllNodesWithText("Could not load the organization library. Check the connection and try again.").fetchSemanticsNodes().size,
                "Requests: ${server.requestCount}")
            compose.onNodeWithText("Operations").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Audit orders", substring = true).fetchSemanticsNodes().isNotEmpty() }
            compose.runOnIdle { scene.session.disconnect() }
            compose.waitUntil(5_000) { compose.onAllNodesWithText("Audit orders", substring = true).fetchSemanticsNodes().isEmpty() }
        }
    }

    @Test
    fun ownerViewsRenderedSavedChartThenDisconnectHidesIt() {
        MockWebServer().use { server ->
            server.start()
            val bound = connection(server)
            val scene = scene(bound)
            val showing = mutableStateOf(false)
            val bot = Bot("bot-one", "thread-one", "Ada", "", "", false, "blue", false,
                ModelSelection("model", "local"), 0.0)
            compose.setContent {
                CompanionTheme(darkTheme = false) {
                    if (showing.value) SavedDataChartsDialog(scene.session, bound.id, listOf(bot)) { showing.value = false }
                }
            }
            server.enqueue(identity())
            compose.runOnIdle { scene.session.connect() }
            compose.waitUntil(20_000) { compose.runOnIdle { scene.session.status.value } == Session.Status.Live }
            server.enqueue(identity())
            server.enqueue(MockResponse().setBody("""{"sheet":{"botId":"bot-one","cards":[{"id":"c_1","kind":"chart","title":"Revenue","status":"ready","result":"c_1","rowCount":12}]}}"""))
            val output = ByteArrayOutputStream()
            Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, output)
            server.enqueue(identity())
            server.enqueue(MockResponse().setHeader("Content-Type", "image/png").setBody(Buffer().write(output.toByteArray())))
            compose.runOnIdle { showing.value = true }
            compose.onNodeWithText("Ada").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithText("Revenue").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText("Revenue").performClick()
            compose.waitUntil(10_000) {
                compose.onAllNodesWithContentDescription("Revenue").fetchSemanticsNodes().isNotEmpty()
            }
            compose.runOnIdle { scene.session.disconnect() }
            compose.waitUntil(5_000) { compose.onAllNodesWithText("Revenue").fetchSemanticsNodes().isEmpty() }
        }
    }
}
