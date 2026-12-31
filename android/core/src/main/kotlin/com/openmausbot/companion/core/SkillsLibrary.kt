package com.openmausbot.companion.core

import kotlinx.serialization.Serializable

private val skillName = Regex("[a-z0-9-]{1,64}")

@Serializable
data class LibrarySkillBot(val id: String, val name: String)

@Serializable
data class LibrarySkill(
    val name: String,
    val description: String,
    val source: String,
    val enabled: Boolean,
    val everyBot: Boolean,
    val tags: List<String>,
    val version: String?,
    val importedAt: String,
    val license: String? = null,
    val compatibility: String? = null,
    val warnings: List<String>,
    val assignedBots: List<LibrarySkillBot>,
) {
    val valid: Boolean get() = skillName.matches(name) && description.length <= 2_000 &&
        source.length in 1..2_000 && importedAt.length in 1..64 &&
        (version?.length ?: 0) <= 100 && (license?.length ?: 0) <= 500 &&
        (compatibility?.length ?: 0) <= 500 && tags.size <= 100 && tags.all { it.length <= 100 } &&
        warnings.size <= 100 && warnings.all { it.length <= 1_000 } &&
        assignedBots.size <= 500 && assignedBots.all { it.id.length in 1..128 && it.name.length <= 256 }
}

@Serializable
internal data class LibrarySkillList(val skills: List<LibrarySkill>) {
    fun checked(): List<LibrarySkill> {
        if (skills.size > 500 || skills.any { !it.valid } || skills.map { it.name }.toSet().size != skills.size) {
            throw APIError.Transport("Unable to verify the skills library.")
        }
        return skills
    }
}

@Serializable
data class LibraryReview(val revision: String, val skill: LibrarySkill) {
    val valid: Boolean get() = revision.matches(Regex("[a-f0-9]{64}")) && skill.valid &&
        skill.source == "local-import" && skill.version == null && !skill.everyBot && skill.assignedBots.size <= 10
}

@Serializable
internal data class SavedLibraryReview(val name: String, val enabled: Boolean)

@Serializable
data class LibrarySkillText(val text: String, val review: LibraryReview? = null) {
    fun checked(): String {
        if (review?.valid == false || text.length > 100_000 || text.any { it == '\u0000' }) {
            throw APIError.Transport("Unable to verify this skill.")
        }
        return text
    }
}

internal fun checkedLibrarySkillName(name: String): String {
    require(skillName.matches(name))
    return name
}
