package com.openmausbot.companion

import androidx.compose.ui.test.assertDoesNotExist
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.openmausbot.companion.storage.OnboardingPreferences
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class MainActivityLifecycleTest {
    @get:Rule
    val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun dismissedWelcomeSurvivesActivityRecreationAndBackgrounding() {
        val app = compose.activity.application as OpenMausApp
        runBlocking { app.onboarding.setWelcomeSeen(false) }
        val welcome = compose.activity.getString(R.string.mobile_onboarding_welcome_title)
        val skip = compose.activity.getString(R.string.mobile_onboarding_not_now)
        val unpairedHome = compose.activity.getString(R.string.mobile_onboarding_unpaired_title)

        awaitText(welcome)
        compose.onNodeWithText(skip).performClick()
        awaitText(unpairedHome)
        assertTrue(OnboardingPreferences(app).welcomeSeen.value)

        compose.activityRule.scenario.recreate()
        awaitText(unpairedHome)
        compose.onNodeWithText(welcome).assertDoesNotExist()

        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        awaitText(unpairedHome)
        compose.onNodeWithText(welcome).assertDoesNotExist()
    }

    private fun awaitText(text: String) {
        compose.waitUntil(timeoutMillis = 10_000) {
            compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText(text).assertIsDisplayed()
    }
}
