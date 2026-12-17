package dev.taskdesk.mobile

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.util.Size
import android.webkit.MimeTypeMap
import java.util.concurrent.ConcurrentHashMap

/**
 * The name a shared or picked file shows with (chips, "Share to…") and is saved under on the Taskdesk. A content:// URI's
 * last path segment is often no name at all: gallery apps share `content://media/…/831846508`, so the name comes from
 * the provider's `OpenableColumns.DISPLAY_NAME`, else a plain name with the extension of the file's type ("image.png").
 * Names are kept per URI: a share's read grant can end with the activity that got it, so MainActivity asks right when
 * the share comes in (`remember`).
 */
object FileNames {
    private val known = ConcurrentHashMap<Uri, String>()

    /** The name to show and upload a file under. Pure, tested (FileNamesTest). */
    fun pick(display: String?, segment: String?, mime: String?, ext: String?): String {
        display?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
        // A segment is a file's name only when it has an extension ("report.pdf"); a bare id ("831846508") is not.
        val seg = segment?.substringAfterLast('/')?.trim().orEmpty()
        if (seg.contains('.') && !seg.startsWith('.') && seg.substringAfterLast('.').isNotEmpty()) return seg
        val base = when (mime?.substringBefore('/')?.lowercase()) {
            "image" -> "image"
            "video" -> "video"
            "audio" -> "audio"
            else -> "file"
        }
        val e = ext?.trim()?.trimStart('.')?.lowercase()?.takeIf { it.isNotEmpty() }
        return if (e != null) "$base.$e" else base
    }

    /** A file already on the Taskdesk, back in the reply box with its message (Fork, Rewind, Edit): its place among the picked files. */
    fun serverUri(path: String): Uri = Uri.Builder().scheme(SERVER).path(path).build()

    /** The Taskdesk path of a `serverUri`, else null. */
    fun serverPath(uri: Uri): String? = uri.path?.takeIf { uri.scheme == SERVER }
    private const val SERVER = "taskdesk-file"

    /** The name of `uri` (asked once, then from memory). */
    fun of(ctx: Context, uri: Uri): String = known[uri] ?: resolve(ctx, uri).also { known[uri] = it }

    /** Asks the names of a share's files while its read grant is surely there. */
    fun remember(ctx: Context, uris: List<Uri>) { uris.forEach { of(ctx, it) } }

    private fun resolve(ctx: Context, uri: Uri): String {
        val cr = ctx.contentResolver
        val display = runCatching {
            cr.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst() && !c.isNull(0)) c.getString(0) else null
            }
        }.getOrNull()
        val mime = runCatching { cr.getType(uri) }.getOrNull()
        val ext = mime?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }
        return pick(display, uri.lastPathSegment, mime, ext)
    }

    /** True when the file is a picture (its type from the provider, else its name). */
    fun isImage(ctx: Context, uri: Uri): Boolean {
        val mime = runCatching { ctx.contentResolver.getType(uri) }.getOrNull()
            ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(of(ctx, uri).substringAfterLast('.', "").lowercase())
        return mime?.startsWith("image/") == true
    }

    /** A small picture of an image file (`px` wide and high at most), or null. Reads the file: call it off the main thread. */
    fun thumbnail(ctx: Context, uri: Uri, px: Int): Bitmap? = runCatching {
        if (!isImage(ctx, uri)) return@runCatching null
        if (Build.VERSION.SDK_INT >= 29) return@runCatching ctx.contentResolver.loadThumbnail(uri, Size(px, px), null)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        var sample = 1
        while (bounds.outWidth / (sample * 2) >= px && bounds.outHeight / (sample * 2) >= px) sample *= 2
        ctx.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) }
    }.getOrNull()
}
