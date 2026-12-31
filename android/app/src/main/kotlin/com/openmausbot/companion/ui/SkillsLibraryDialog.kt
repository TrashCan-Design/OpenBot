package com.openmausbot.companion.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
import com.openmausbot.companion.core.LibraryReview
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.openmausbot.companion.R
import com.openmausbot.companion.core.APIError
import com.openmausbot.companion.core.LibrarySkill
import com.openmausbot.companion.core.Session
import kotlinx.coroutines.CancellationException

@Composable
internal fun SkillsLibraryDialog(session: Session, connectionId: String, dismiss: () -> Unit) {
    val connection by session.connection.collectAsState()
    val status by session.status.collectAsState()
    if (connection?.id != connectionId || connection?.pairedWithServer != true ||
        "admin" !in connection?.serverScopes.orEmpty() || status != Session.Status.Live
    ) {
        LaunchedEffect(connection, status) { dismiss() }
        return
    }
    var skills by remember(connectionId) { mutableStateOf<List<LibrarySkill>?>(null) }
    var selected by remember(connectionId) { mutableStateOf<LibrarySkill?>(null) }
    val scope = rememberCoroutineScope()
    var review by remember(connectionId, selected) { mutableStateOf<LibraryReview?>(null) }
    var confirming by remember(connectionId, selected) { mutableStateOf(false) }
    var saving by remember(connectionId) { mutableStateOf(false) }
    var text by remember(connectionId) { mutableStateOf<String?>(null) }
    var query by remember(connectionId) { mutableStateOf("") }
    var loading by remember(connectionId) { mutableStateOf(true) }
    var error by remember(connectionId) { mutableStateOf<Int?>(null) }

    AlertDialog(
        properties = privateDialog,
        modifier = privateDialogBounds,
        onDismissRequest = dismiss,
        title = { Text(stringResource(R.string.mobile_skills_library_title)) },
        text = {
            LaunchedEffect(session, connectionId) {
                try {
                    val listed = session.withShareClient(connectionId) { it.librarySkills() }
                    if (session.connection.value?.id == connectionId && session.status.value == Session.Status.Live) skills = listed
                    else dismiss()
                } catch (failure: APIError) {
                    when ((failure as? APIError.Status)?.code) {
                        401, 403 -> dismiss()
                        404 -> error = R.string.mobile_skills_library_off
                        else -> error = R.string.mobile_skills_library_failed
                    }
                } catch (failure: CancellationException) {
                    throw failure
                } catch (_: Exception) {
                    error = R.string.mobile_skills_library_failed
                } finally {
                    loading = false
                }
            }

            LaunchedEffect(session, connectionId, selected?.name) {
                val skill = selected ?: return@LaunchedEffect
                text = null
                error = null
                loading = true
                try {
                    val content = session.withShareClient(connectionId) { it.librarySkillDetails(skill.name) }
                    if (session.connection.value?.id == connectionId && session.status.value == Session.Status.Live && selected?.name == skill.name) {
                        text = content.text
                        review = content.review?.takeIf { it.skill == skill }
                    } else dismiss()
                } catch (failure: APIError) {
                    if ((failure as? APIError.Status)?.code in listOf(401, 403)) dismiss()
                    else error = R.string.mobile_skills_library_failed
                } catch (failure: CancellationException) {
                    throw failure
                } catch (_: Exception) {
                    error = R.string.mobile_skills_library_failed
                } finally {
                    loading = false
                }
            }

            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val skill = selected
                if (skill == null) {
                    if (loading) CircularProgressIndicator()
                    error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                    skills?.let { entries ->
                        OutlinedTextField(
                            value = query,
                            onValueChange = { query = it.take(100) },
                            label = { Text(stringResource(R.string.mobile_skills_library_search)) },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth(),
                        )
                        val visible = entries.filter {
                            query.isBlank() || it.name.contains(query.trim(), ignoreCase = true) ||
                                it.description.contains(query.trim(), ignoreCase = true)
                        }
                        if (visible.isEmpty()) Text(stringResource(R.string.mobile_skills_library_empty))
                        visible.take(40).forEach { entry ->
                            TextButton(onClick = {
                                text = null
                                error = null
                                loading = true
                                selected = entry
                            }, modifier = Modifier.fillMaxWidth()) {
                                Text(entry.name)
                            }
                            Text(entry.description, style = MaterialTheme.typography.bodySmall)
                        }
                        if (visible.size > 40) Text(stringResource(R.string.mobile_skills_library_more, 40, visible.size))
                    }
                } else {
                    TextButton(enabled = !saving, onClick = { selected = null; text = null; error = null; loading = false }) {
                        Text(stringResource(R.string.mobile_skills_library_back))
                    }
                    Text(skill.name, style = MaterialTheme.typography.titleMedium)
                    Text(skill.description)
                    Text(stringResource(if (skill.enabled) R.string.mobile_skills_library_enabled else R.string.mobile_skills_library_disabled))
                    Text(stringResource(R.string.mobile_skills_library_source, skill.source))
                    if (skill.everyBot) Text(stringResource(R.string.mobile_skills_library_every_bot))
                    else if (skill.assignedBots.isNotEmpty()) {
                        Text(stringResource(R.string.mobile_skills_library_assigned, skill.assignedBots.take(10).joinToString { it.name }))
                        if (skill.assignedBots.size > 10) {
                            Text(stringResource(R.string.mobile_skills_library_more_assigned, skill.assignedBots.size - 10))
                        }
                    }
                    skill.warnings.forEach { Text(it, color = MaterialTheme.colorScheme.error) }
                    if (loading) CircularProgressIndicator()
                    error?.let { Text(stringResource(it), color = MaterialTheme.colorScheme.error) }
                    text?.let { SelectionContainer { Text(it) } }
                    review?.let { current ->
                        if (confirming) {
                            Text(stringResource(R.string.mobile_skill_effect, skill.name, skill.assignedBots.size))
                            TextButton(enabled = !saving, onClick = { confirming = false }) {
                                Text(stringResource(R.string.mobile_cancel_77dfd213))
                            }
                        }
                        val label = when {
                            confirming -> R.string.mobile_skill_confirm
                            skill.enabled -> R.string.mobile_skill_disable
                            else -> R.string.mobile_skill_enable
                        }
                        TextButton(enabled = !saving, onClick = {
                            if (!confirming) confirming = true
                            else if (!saving) {
                                saving = true
                                scope.launch {
                                    try {
                                        session.withShareClient(connectionId) { it.confirmLibraryReview(current) }
                                        val updated = skill.copy(enabled = !skill.enabled)
                                        skills = skills?.map { if (it.name == skill.name) updated else it }
                                        selected = updated
                                    } catch (failure: CancellationException) {
                                        throw failure
                                    } catch (failure: Exception) {
                                        if ((failure as? APIError.Status)?.code in listOf(401, 403)) dismiss()
                                        else error = R.string.mobile_skill_check
                                    } finally {
                                        review = null
                                        saving = false
                                    }
                                }
                            }
                        }) { Text(stringResource(label)) }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = dismiss) { Text(stringResource(R.string.mobile_done_e9b450d1)) }
        },
    )
}
