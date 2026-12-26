package com.openmausbot.companion.sharing

import android.content.ContentProvider
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.provider.OpenableColumns
import com.openmausbot.companion.ui.ShareLoadException
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.security.MessageDigest
import java.util.Base64
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowContentResolver

/**
 * The loader against a real [ContentResolver], because its whole job is to turn
 * someone else's URI grant into bytes this app still owns after the trampoline
 * finishes. What may be sent is [com.openmausbot.companion.ui.SharePolicy]'s;
 * this is about what reaches the cache.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ShareItemLoaderTest {

    private val context: Context = RuntimeEnvironment.getApplication()
    private val resolver: ContentResolver get() = context.contentResolver
    private val inboxRoot: File get() = ShareInbox.root(context.cacheDir)
    private val provider = SharedFiles()

    /** A 1x1 PNG: real bytes, so the copied file can be compared to them. */
    private val png: ByteArray = Base64.getDecoder().decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAE" +
            "hQGAhKmMIQAAAABJRU5ErkJggg==",
    )

    @Before
    fun registerTheSendingApp() {
        ShadowContentResolver.registerProviderInternal(AUTHORITY, provider)
    }

    @Test
    fun sharedTextArrivesInlineRatherThanAsAFile() {
        val items = ShareItemLoader.load(
            send { putExtra(Intent.EXTRA_TEXT, "  ship it  ") },
            resolver,
            inboxRoot,
        )

        assertEquals(listOf("ship it"), items.text)
        assertEquals(emptyList(), items.urls)
        assertEquals(emptyList(), items.attachments)
        assertEquals(0, items.ignoredCount)
    }

    @Test
    fun aSharedWebAddressArrivesAsALinkRatherThanAsText() {
        val items = ShareItemLoader.load(
            send { putExtra(Intent.EXTRA_TEXT, "https://example.com/post") },
            resolver,
            inboxRoot,
        )

        assertEquals(listOf("https://example.com/post"), items.urls)
        assertEquals(emptyList(), items.text)
    }

    @Test
    fun aSharedImageIsCopiedIntoTheCacheWhileTheGrantIsStillAlive() {
        val photo = content("photo.png", "image/png", png)

        val items = ShareItemLoader.load(
            send {
                type = "image/png"
                putExtra(Intent.EXTRA_STREAM, photo)
            },
            resolver,
            inboxRoot,
        )

        val attachment = items.attachments.single()
        assertEquals(LocalShareAttachment.Kind.IMAGE, attachment.kind)
        assertEquals("image/png", attachment.mime)
        assertEquals("photo.png", attachment.name)
        assertEquals(png.size, attachment.bytes)
        // The grant dies with the Activity, so only these bytes can be sent later.
        assertTrue(attachment.file.isFile, "${attachment.file} was never written")
        assertContentEquals(png, attachment.file.readBytes())
        assertEquals(items.inboxDir, attachment.file.parentFile)
        assertTrue(attachment.file.absolutePath.startsWith(inboxRoot.absolutePath))
    }

    @Test
    fun fourItemsAreAcceptedAndAFifthIsRefusedRatherThanDropped() {
        val four = (1..4).map { content("photo$it.png", "image/png", png) }
        val accepted = ShareItemLoader.load(sendMultiple(four), resolver, inboxRoot)
        assertEquals(4, accepted.attachments.size)

        val five = (1..5).map { content("shot$it.png", "image/png", png) }
        val refusal = assertFailsWith<ShareLoadException> {
            ShareItemLoader.load(sendMultiple(five), resolver, inboxRoot)
        }

        assertEquals("Send up to 4 items at a time.", refusal.message)
        // A refused share leaves nothing of itself in the cache.
        assertEquals(emptyList(), inboxRoot.listFiles().orEmpty().toList())
    }

    @Test
    fun fourPhotosPlusACaptionAreAcceptedBecauseExtraTextIsNotAnAttachment() {
        val four = (1..4).map { content("photo$it.png", "image/png", png) }
        val items = ShareItemLoader.load(
            sendMultiple(four).apply { putExtra(Intent.EXTRA_TEXT, "vacation set") },
            resolver,
            inboxRoot,
        )

        assertEquals(4, items.attachments.size)
        assertEquals(listOf("vacation set"), items.text)
    }

    @Test
    fun aShareLargerThanTheCopyCeilingIsRefusedAndLeavesNoPartialFile() {
        val (photo, stream) = streamedContent("photo.png", "image/png", FILE_LIMIT + 1)

        val refusal = assertFailsWith<ShareLoadException> {
            ShareItemLoader.load(
                send {
                    type = "image/png"
                    putExtra(Intent.EXTRA_STREAM, photo)
                },
                resolver,
                inboxRoot,
            )
        }

        assertEquals("photo.png is larger than 100 MB.", refusal.message)
        assertEquals(FILE_LIMIT + 1, stream.consumed)
        assertTrue(stream.closed)
        assertEquals(emptyList(), inboxRoot.listFiles().orEmpty().toList())
    }

    @Test
    fun aFileJustBelowTheCopyCeilingPreservesEveryByte() = assertFileBoundary(FILE_LIMIT - 1)

    @Test
    fun aFileAtTheCopyCeilingPreservesEveryByte() = assertFileBoundary(FILE_LIMIT)

    @Test
    fun aFileAboveTheCopyCeilingIsRefusedAndLeavesNoPartialFile() {
        val (document, stream) = streamedContent("document.pdf", "application/pdf", FILE_LIMIT + 1)
        val refusal = assertFailsWith<ShareLoadException> {
            ShareItemLoader.load(send { putExtra(Intent.EXTRA_STREAM, document) }, resolver, inboxRoot)
        }
        assertEquals("document.pdf is larger than 100 MB.", refusal.message)
        assertEquals(FILE_LIMIT + 1, stream.consumed)
        assertTrue(stream.closed)
        assertEquals(emptyList(), inboxRoot.listFiles().orEmpty().toList())
    }

    @Test
    fun combinedFilesJustBelowTheTotalCeilingPreserveEveryByte() = assertCombinedBoundary(FILE_LIMIT - 1)

    @Test
    fun combinedFilesAtTheTotalCeilingPreserveEveryByte() = assertCombinedBoundary(FILE_LIMIT)

    @Test
    fun combinedFilesAboveTheTotalCeilingAreRefusedAndLeaveNoPartialFiles() {
        val (first, a) = streamedContent("first.pdf", "application/pdf", FILE_LIMIT / 2)
        val (second, b) = streamedContent("second.pdf", "application/pdf", FILE_LIMIT / 2 + 1)
        val refusal = assertFailsWith<ShareLoadException> {
            ShareItemLoader.load(sendMultiple(listOf(first, second)), resolver, inboxRoot)
        }
        assertEquals("Those files together is larger than 100 MB.", refusal.message)
        assertTrue(a.closed)
        assertTrue(b.closed)
        assertEquals(FILE_LIMIT / 2, a.consumed)
        assertEquals(FILE_LIMIT / 2 + 1, b.consumed)
        assertEquals(emptyList(), inboxRoot.listFiles().orEmpty().toList())
    }

    @Test
    fun aZipAndItsCaptionArePreservedWithoutExtractingItsEntries() {
        val bytes = zipBytes()
        val archive = content("archive.zip", "application/zip", bytes)
        val outside = File(context.cacheDir, "outside.txt").apply { writeText("outside sentinel") }

        val items = ShareItemLoader.load(
            send {
                type = "*/*"
                putExtra(Intent.EXTRA_TEXT, "the build output")
                putExtra(Intent.EXTRA_STREAM, archive)
            },
            resolver,
            inboxRoot,
        )

        assertEquals(listOf("the build output"), items.text)
        assertOpaqueZip(items, bytes)
        assertEquals("outside sentinel", outside.readText())
    }

    @Test
    fun aZipOnlyShareIsPreservedWithoutExtractingItsEntries() {
        val bytes = zipBytes()
        val archive = content("archive.zip", "application/zip", bytes)
        val outside = File(context.cacheDir, "outside.txt").apply { writeText("outside sentinel") }
        val items = ShareItemLoader.load(
            send { type = "application/zip"; putExtra(Intent.EXTRA_STREAM, archive) },
            resolver,
            inboxRoot,
        )
        assertEquals(emptyList(), items.text)
        assertOpaqueZip(items, bytes)
        assertEquals("outside sentinel", outside.readText())
    }

    @Test
    fun anUnsupportedFileIsLeftOutOfAShareThatAlsoCarriesText() {
        val unsupported = content("file.unknown", "application/x-unknown", byteArrayOf(1, 2, 3))
        val items = ShareItemLoader.load(
            send { type = "*/*"; putExtra(Intent.EXTRA_TEXT, "the caption"); putExtra(Intent.EXTRA_STREAM, unsupported) },
            resolver,
            inboxRoot,
        )
        assertEquals(listOf("the caption"), items.text)
        assertEquals(emptyList(), items.urls)
        assertEquals(emptyList(), items.attachments)
        assertEquals(1, items.ignoredCount)
        assertEquals(emptyList(), items.inboxDir.listFiles().orEmpty().toList())
    }

    @Test
    fun aShareOfOnlyUnsupportedFilesIsRefused() {
        val unsupported = content("file.unknown", "application/x-unknown", byteArrayOf(1, 2, 3))
        val refusal = assertFailsWith<ShareLoadException> {
            ShareItemLoader.load(
                send { type = "application/x-unknown"; putExtra(Intent.EXTRA_STREAM, unsupported) },
                resolver,
                inboxRoot,
            )
        }

        assertEquals("There isn't any text, link, image, or supported document to send.", refusal.message)
        assertEquals(emptyList(), inboxRoot.listFiles().orEmpty().toList())
    }

    private fun assertFileBoundary(size: Long) {
        val (document, stream) = streamedContent("document.pdf", "application/pdf", size)
        val items = ShareItemLoader.load(send { putExtra(Intent.EXTRA_STREAM, document) }, resolver, inboxRoot)
        assertEquals(emptyList(), items.text)
        assertEquals(emptyList(), items.urls)
        assertEquals(0, items.ignoredCount)
        assertStreamAttachment(items.attachments.single(), "document.pdf", size)
        assertEquals(size, stream.consumed)
        assertTrue(stream.closed)
        assertEquals(listOf(items.attachments.single().file), items.inboxDir.listFiles().orEmpty().toList())
    }

    private fun assertCombinedBoundary(total: Long) {
        val firstSize = FILE_LIMIT / 2
        val (first, a) = streamedContent("first.pdf", "application/pdf", firstSize)
        val (second, b) = streamedContent("second.pdf", "application/pdf", total - firstSize)
        val items = ShareItemLoader.load(sendMultiple(listOf(first, second)), resolver, inboxRoot)
        assertEquals(2, items.attachments.size)
        assertEquals(0, items.ignoredCount)
        assertStreamAttachment(items.attachments[0], "first.pdf", firstSize)
        assertStreamAttachment(items.attachments[1], "second.pdf", total - firstSize)
        assertEquals(firstSize, a.consumed)
        assertEquals(total - firstSize, b.consumed)
        assertTrue(a.closed)
        assertTrue(b.closed)
        assertEquals(items.attachments.map { it.file }.toSet(), items.inboxDir.listFiles().orEmpty().toSet())
    }

    private fun assertStreamAttachment(attachment: LocalShareAttachment, name: String, size: Long) {
        assertEquals(LocalShareAttachment.Kind.FILE, attachment.kind)
        assertEquals("application/pdf", attachment.mime)
        assertEquals(name, attachment.name)
        assertEquals(size.toInt(), attachment.bytes)
        assertEquals(size, attachment.file.length())
        val expected = MessageDigest.getInstance("SHA-256")
        val block = ByteArray(64 * 1_024) { 0x5a.toByte() }
        var remaining = size
        while (remaining > 0) {
            val count = minOf(block.size.toLong(), remaining).toInt()
            expected.update(block, 0, count)
            remaining -= count
        }
        val actual = MessageDigest.getInstance("SHA-256")
        attachment.file.inputStream().use { input ->
            while (true) {
                val count = input.read(block)
                if (count < 0) break
                actual.update(block, 0, count)
            }
        }
        assertContentEquals(expected.digest(), actual.digest())
    }

    private fun assertOpaqueZip(items: LoadedShareItems, bytes: ByteArray) {
        val attachment = items.attachments.single()
        assertEquals(emptyList(), items.urls)
        assertEquals(0, items.ignoredCount)
        assertEquals(LocalShareAttachment.Kind.FILE, attachment.kind)
        assertEquals("application/zip", attachment.mime)
        assertEquals("archive.zip", attachment.name)
        assertEquals(bytes.size, attachment.bytes)
        assertEquals(bytes.size.toLong(), attachment.file.length())
        assertContentEquals(bytes, attachment.file.readBytes())
        assertEquals(listOf(attachment.file), items.inboxDir.listFiles().orEmpty().toList())
        assertFalse(File(items.inboxDir, "payload").exists())
        assertFalse(File(inboxRoot, "outside.txt").exists())
    }

    private fun zipBytes(): ByteArray = ByteArrayOutputStream().use { bytes ->
        ZipOutputStream(bytes).use { zip ->
            for (name in listOf("../../outside.txt", "payload/inside.txt")) {
                zip.putNextEntry(ZipEntry(name).apply { time = 0 })
                zip.write("opaque archive fixture".toByteArray())
                zip.closeEntry()
            }
        }
        bytes.toByteArray()
    }

    private fun streamedContent(name: String, mime: String, size: Long): Pair<Uri, PatternStream> {
        val uri = Uri.parse("content://$AUTHORITY/$name")
        provider.types[uri.toString()] = mime
        provider.names[uri.toString()] = name
        val stream = PatternStream(size)
        shadowOf(resolver).registerInputStreamSupplier(uri) { stream }
        return uri to stream
    }

    private class PatternStream(private val size: Long) : InputStream() {
        var consumed = 0L
            private set
        var closed = false
            private set

        override fun read(): Int = if (consumed >= size) -1 else { consumed += 1; 0x5a }
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            if (consumed >= size) return -1
            val count = minOf(length.toLong(), size - consumed).toInt()
            buffer.fill(0x5a.toByte(), offset, offset + count)
            consumed += count
            return count
        }
        override fun close() { closed = true }
    }

    @Test
    fun sharedZipArchivesAreCopiedAsFilesWithTheirCaption() {
        val bytes = byteArrayOf(0x50, 0x4B, 0x03, 0x04)
        for (mime in listOf("application/zip", "application/x-zip-compressed")) {
            val archive = content("archive.zip", mime, bytes)
            val items = ShareItemLoader.load(
                send {
                    type = mime
                    putExtra(Intent.EXTRA_TEXT, "the build output")
                    putExtra(Intent.EXTRA_STREAM, archive)
                },
                resolver,
                inboxRoot,
            )

            assertEquals(listOf("the build output"), items.text)
            val attachment = items.attachments.single()
            assertEquals(LocalShareAttachment.Kind.FILE, attachment.kind)
            assertEquals("archive.zip", attachment.name)
            assertEquals(mime, attachment.mime)
            assertContentEquals(bytes, attachment.file.readBytes())
            assertEquals(items.inboxDir, attachment.file.parentFile)
            assertEquals(0, items.ignoredCount)
        }
    }

    private fun send(build: Intent.() -> Unit): Intent = Intent(Intent.ACTION_SEND).apply(build)

    private fun sendMultiple(uris: List<Uri>): Intent = Intent(Intent.ACTION_SEND_MULTIPLE).apply {
        type = "image/png"
        putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
    }

    /** One file the sending app exposes: a type, a display name, and bytes. */
    private fun content(name: String, mime: String, bytes: ByteArray): Uri {
        val uri = Uri.parse("content://$AUTHORITY/$name")
        provider.types[uri.toString()] = mime
        provider.names[uri.toString()] = name
        shadowOf(resolver).registerInputStreamSupplier(uri) { ByteArrayInputStream(bytes) }
        return uri
    }

    private class SharedFiles : ContentProvider() {
        val types = mutableMapOf<String, String>()
        val names = mutableMapOf<String, String>()

        override fun onCreate(): Boolean = true

        override fun getType(uri: Uri): String? = types[uri.toString()]

        override fun query(
            uri: Uri,
            projection: Array<out String>?,
            selection: String?,
            selectionArgs: Array<out String>?,
            sortOrder: String?,
        ): Cursor? {
            val name = names[uri.toString()] ?: return null
            return MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME)).apply { addRow(arrayOf(name)) }
        }

        override fun insert(uri: Uri, values: ContentValues?): Uri? = null

        override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

        override fun update(
            uri: Uri,
            values: ContentValues?,
            selection: String?,
            selectionArgs: Array<out String>?,
        ): Int = 0
    }

    private companion object {
        const val AUTHORITY = "com.example.gallery"
        const val FILE_LIMIT = 100L * 1_024 * 1_024
    }
}
