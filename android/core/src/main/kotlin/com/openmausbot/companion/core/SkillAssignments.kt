package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

@Serializable
internal data class BotSkillAssignments(val assignedSkills: List<String>? = null) {
    fun checked(): List<String> = checkedAssignments(assignedSkills.orEmpty())
}

@Serializable
internal data class SavedBotSkillAssignments(val assignedSkills: List<String>) {
    fun checked(expected: List<String>): List<String> = checkedAssignments(assignedSkills).also {
        if (it != expected) throw APIError.Transport("Unable to verify saved skill assignments.")
    }
}

internal fun checkedAssignments(names: List<String>): List<String> {
    if (names.size > 200 || names.distinct().size != names.size || names.any { !Regex("[a-z0-9-]{1,64}").matches(it) }) {
        throw APIError.Transport("Unable to verify skill assignments.")
    }
    return names
}
