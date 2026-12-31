package com.openmausbot.companion.core

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

private val packageIdPattern = Regex("[a-f0-9-]{36}")
private val chartIdPattern = Regex("c_[0-9]+")

internal fun checkedPackageId(id: String): String = id.also { require(packageIdPattern.matches(it)) }
internal fun checkedChartId(id: String): String = id.also { require(chartIdPattern.matches(it)) }

@Serializable
data class OrganizationName(val id: String, val name: String)

@Serializable
data class OrganizationPublisher(val name: String)

@Serializable
data class OrganizationRelease(val version: String, val notes: String)

@Serializable
data class OrganizationContents(
    val bots: Int,
    val skills: Int,
    val rooms: Int,
    val routines: Int,
    val connections: Int,
)

@Serializable
data class OrganizationPackage(
    val packageId: String,
    val name: String,
    val tagline: String,
    val kind: String,
    val publisher: OrganizationPublisher,
    val release: OrganizationRelease? = null,
    val contents: OrganizationContents,
    val blob: String,
) {
    internal val valid: Boolean get() = packageIdPattern.matches(packageId) && name.length in 1..100 &&
        tagline.length in 1..160 && kind in setOf("team", "library") && publisher.name.length in 1..100 &&
        (release == null || (release.version.length in 1..64 && release.notes.length <= 4_000)) &&
        listOf(contents.bots, contents.skills, contents.rooms, contents.routines, contents.connections)
            .all { it in 0..1_000 } && blob in setOf("ready", "unavailable", "unsupported")
}

@Serializable
data class OrganizationCatalog(val organization: OrganizationName?, val packages: List<OrganizationPackage>) {
    internal fun checked(): OrganizationCatalog {
        if ((organization == null && packages.isNotEmpty()) ||
            (organization != null && (!packageIdPattern.matches(organization.id) || organization.name.length !in 1..100)) ||
            packages.size > 100 ||
            packages.any { !it.valid } || packages.map { it.packageId }.distinct().size != packages.size
        ) throw APIError.Transport("Unable to verify the organization library.")
        return this
    }
}

@Serializable
data class OrganizationPackageDetails(
    val name: String,
    val summary: String,
    val notes: String? = null,
    val category: String,
    val license: String,
    val outcomes: List<String>,
)

@Serializable
data class OrganizationDocument(@SerialName("package") val details: OrganizationPackageDetails)

@Serializable
data class OrganizationPreview(val `package`: OrganizationPackage, val document: OrganizationDocument) {
    internal fun checked(id: String): OrganizationPreview {
        val details = document.details
        if (`package`.packageId != id || !`package`.valid || details.name.length !in 1..100 ||
            details.summary.length !in 1..2_000 || (details.notes?.length ?: 0) > 4_000 ||
            details.category.length !in 1..80 || details.license.length !in 1..80 ||
            details.outcomes.size !in 1..12 || details.outcomes.any { it.length !in 1..240 }
        ) throw APIError.Transport("Unable to verify this library package.")
        return this
    }
}

@Serializable
internal data class SavedDataResponse(val sheet: SavedDataSheet)

@Serializable
internal data class SavedDataSheet(val botId: String, val cards: List<SavedDataCard>)

@Serializable
internal data class SavedDataCard(
    val id: String,
    val kind: String,
    val title: String,
    val status: String,
    val result: String? = null,
    val rowCount: Int? = null,
)

data class SavedDataChart(val id: String, val title: String, val rowCount: Int?)

internal fun SavedDataResponse.charts(botId: String): List<SavedDataChart> {
    if (sheet.botId != botId || sheet.cards.size > 500 || sheet.cards.any {
            !chartIdPattern.matches(it.id) || it.title.length !in 1..200 ||
                it.kind !in setOf("chart", "table", "text") || it.status !in setOf("ready", "running", "failed") ||
                (it.rowCount != null && it.rowCount !in 0..10_000_000)
        }
    ) throw APIError.Transport("Unable to verify saved Data charts.")
    return sheet.cards.filter { it.kind == "chart" && it.status == "ready" && it.result != null }
        .map { SavedDataChart(it.id, it.title, it.rowCount) }
}
