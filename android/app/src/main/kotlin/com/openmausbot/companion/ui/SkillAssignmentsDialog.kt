package com.openmausbot.companion.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.Bot
import com.openmausbot.companion.core.LibrarySkill
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun SkillAssignmentsDialog(session: Session, connectionId: String, bots: List<Bot>, dismiss: () -> Unit) {
    if (!ownerReadAvailable(session, connectionId, dismiss)) return
    val visibleBots = bots.filter { it.hidden != true }.take(100)
    var botId by remember(connectionId) { mutableStateOf<String?>(null) }
    val bot = visibleBots.firstOrNull { it.id == botId }
    if (bot == null) {
        AlertDialog(
            properties = privateDialog,
            modifier = privateDialogBounds,
            onDismissRequest = dismiss,
            title = { Text(stringResource(R.string.mobile_skill_assign_title)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    if (visibleBots.isEmpty()) Text(stringResource(R.string.mobile_data_charts_no_bots))
                    visibleBots.forEach { choice ->
                        TextButton(onClick = { botId = choice.id }, modifier = Modifier.fillMaxWidth()) {
                            Text(choice.name)
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_done_e9b450d1)) } },
        )
    } else {
        key(bot.id) {
            SkillAssignmentEditor(session, connectionId, bot, { botId = null }, dismiss)
        }
    }
}

@Composable
private fun SkillAssignmentEditor(
    session: Session,
    connectionId: String,
    bot: Bot,
    back: () -> Unit,
    dismiss: () -> Unit,
) {
    val status by session.status.collectAsState()
    val connection by session.connection.collectAsState()
    if (connection?.id != connectionId || status != Session.Status.Live) return
    val scope = rememberCoroutineScope()
    var catalog by remember { mutableStateOf<List<LibrarySkill>?>(null) }
    var original by remember { mutableStateOf<List<String>?>(null) }
    var chosen by remember { mutableStateOf<Set<String>>(emptySet()) }
    var query by remember { mutableStateOf("") }
    var revision by remember { mutableStateOf(0) }
    var loading by remember { mutableStateOf(true) }
    var confirming by remember { mutableStateOf(false) }
    var uncertain by remember { mutableStateOf(false) }
    var saved by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<Int?>(null) }
    val availableNames = catalog.orEmpty().mapTo(mutableSetOf()) { it.name }
    val knownOriginal = original?.all { it in availableNames } == true
    val selectedNames = catalog.orEmpty().map { it.name }.filter { it in chosen }
    val changed = original != null && chosen != original.orEmpty().toSet()

    LaunchedEffect(session, connectionId, bot.id, revision) {
        loading = true
        error = null
        saved = false
        confirming = false
        catalog = null
        original = null
        try {
            val skills = session.withShareClient(connectionId) { it.librarySkills() }
            val assigned = session.withShareClient(connectionId) { it.botLibraryAssignments(bot.id) }
            if (session.status.value != Session.Status.Live || session.connection.value?.id != connectionId) {
                dismiss()
                return@LaunchedEffect
            }
            catalog = skills
            original = assigned
            chosen = assigned.toSet()
            uncertain = false
            if (assigned.any { name -> skills.none { it.name == name } }) error = R.string.mobile_skill_assign_unknown
        } catch (failure: CancellationException) {
            throw failure
        } catch (failure: APIError) {
            if ((failure as? APIError.Status)?.code in listOf(401, 403)) dismiss()
            else error = R.string.mobile_skill_assign_load_error
        } catch (_: Exception) {
            error = R.string.mobile_skill_assign_load_error
        } finally {
            loading = false
        }
    }

    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = dismiss,
        title = { Text(stringResource(R.string.mobile_skill_assign_title)) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                TextButton(onClick = back, enabled = !loading) { Text(stringResource(R.string.mobile_owner_read_back)) }
                Text(bot.name, style = MaterialTheme.typography.titleMedium)
                TextButton(onClick = { revision++ }, enabled = !loading) {
                    Text(stringResource(R.string.mobile_skill_assign_refresh))
                }
                if (loading) CircularProgressIndicator()
                error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                if (uncertain) Text(stringResource(R.string.mobile_skill_assign_uncertain), color = MaterialTheme.colorScheme.error)
                if (saved) Text(stringResource(R.string.mobile_skill_assign_saved))
                catalog?.let { skills ->
                    OutlinedTextField(
                        value = query,
                        onValueChange = { query = it.take(100) },
                        label = { Text(stringResource(R.string.mobile_skills_library_search)) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(stringResource(R.string.mobile_skill_assign_count, chosen.size))
                    val visible = skills.filter { entry -> query.isBlank() ||
                        entry.name.contains(query.trim(), ignoreCase = true) ||
                        entry.description.contains(query.trim(), ignoreCase = true)
                    }
                    if (visible.isEmpty()) Text(stringResource(R.string.mobile_skills_library_empty))
                    visible.take(50).forEach { skill ->
                        Row(
                            Modifier.fillMaxWidth().clickable(enabled = !loading && !uncertain && knownOriginal) {
                                chosen = if (skill.name in chosen) chosen - skill.name else chosen + skill.name
                                saved = false
                            },
                        ) {
                            Checkbox(
                                checked = skill.name in chosen,
                                onCheckedChange = null,
                                enabled = !loading && !uncertain && knownOriginal,
                            )
                            Text(skill.name)
                        }
                    }
                    if (visible.size > 50) Text(stringResource(R.string.mobile_skills_library_more, 50, visible.size))
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = !loading && !uncertain && knownOriginal && changed && selectedNames.size <= 200,
                onClick = { confirming = true },
            ) { Text(stringResource(R.string.mobile_skill_assign_review)) }
        },
        dismissButton = { TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_done_e9b450d1)) } },
    )

    if (confirming) {
        val reviewedBotId = bot.id
        val reviewedNames = selectedNames
        AlertDialog(
            properties = privateDialog,
            modifier = privateDialogBounds,
            onDismissRequest = { confirming = false },
            title = { Text(stringResource(R.string.mobile_skill_assign_confirm_title)) },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(stringResource(R.string.mobile_skill_assign_confirm_bot, bot.name))
                    Text(stringResource(R.string.mobile_skill_assign_confirm_count, reviewedNames.size))
                    Text(if (reviewedNames.isEmpty()) stringResource(R.string.mobile_skill_assign_none)
                        else reviewedNames.joinToString("\n"))
                    Text(stringResource(R.string.mobile_skill_assign_replace_warning))
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    if (loading || uncertain || bot.id != reviewedBotId ||
                        selectedNames != reviewedNames || !knownOriginal || !changed ||
                        session.connection.value?.id != connectionId || session.status.value != Session.Status.Live
                    ) {
                        confirming = false
                        return@TextButton
                    }
                    val expectedOriginal = original.orEmpty()
                    confirming = false
                    loading = true
                    error = null
                    scope.launch {
                        var writeStarted = false
                        try {
                            val freshAssignments = session.withShareClient(connectionId) { it.botLibraryAssignments(reviewedBotId) }
                            val freshSkills = session.withShareClient(connectionId) { it.librarySkills() }
                            if (freshAssignments != expectedOriginal ||
                                reviewedNames.any { name -> freshSkills.none { it.name == name } }
                            ) {
                                error = R.string.mobile_skill_assign_changed
                                return@launch
                            }
                            if (session.connection.value?.id != connectionId || session.status.value != Session.Status.Live) {
                                dismiss()
                                return@launch
                            }
                            writeStarted = true
                            session.withOwnerActionClient(connectionId) {
                                it.assignBotLibrarySkills(reviewedBotId, reviewedNames)
                            }
                            val verified = session.withShareClient(connectionId) { it.botLibraryAssignments(reviewedBotId) }
                            if (verified != reviewedNames) throw APIError.Transport("Unable to verify saved skill assignments.")
                            original = verified
                            chosen = verified.toSet()
                            saved = true
                        } catch (failure: CancellationException) {
                            throw failure
                        } catch (failure: APIError) {
                            if ((failure as? APIError.Status)?.code in listOf(401, 403)) dismiss()
                            else if (writeStarted) uncertain = true
                            else error = R.string.mobile_skill_assign_changed
                        } catch (_: Exception) {
                            if (writeStarted) uncertain = true
                            else error = R.string.mobile_skill_assign_changed
                        } finally {
                            loading = false
                        }
                    }
                }) { Text(stringResource(R.string.mobile_skill_assign_save)) }
            },
            dismissButton = {
                TextButton(onClick = { confirming = false }) { Text(stringResource(R.string.mobile_owner_read_back)) }
            },
        )
    }
}
