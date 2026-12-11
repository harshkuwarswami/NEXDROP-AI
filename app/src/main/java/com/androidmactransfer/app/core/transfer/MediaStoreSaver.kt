package com.androidmactransfer.app.core.transfer

import android.content.ContentValues
import android.content.Context
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import java.io.File
import java.io.FileInputStream

/**
 * Android MediaStore Saver
 *
 * Saves completed and verified incoming files into Android MediaStore:
 * - Images -> MediaStore.Images (visible to Gallery/Photos)
 * - Videos -> MediaStore.Video (visible to Video Players/Gallery)
 * - Audio -> MediaStore.Audio (visible to Music/Audio Players)
 * - Documents / Other -> MediaStore.Downloads (visible to Files/File Manager)
 *
 * Strictly preserves the original fileName and mimeType, handles IS_PENDING during write,
 * and notifies MediaScanner to ensure immediate discovery.
 */
object MediaStoreSaver {
    private const val TAG = "MediaStoreSaver"

    fun saveToMediaStore(
        context: Context,
        sourceFile: File,
        originalFileName: String,
        mimeType: String?
    ): Uri? {
        if (!sourceFile.exists()) {
            Log.e(TAG, "Source file does not exist: ${sourceFile.absolutePath}")
            return null
        }

        val resolvedMime = mimeType?.takeIf { it.isNotBlank() && it != "application/octet-stream" }
            ?: guessMimeType(originalFileName)

        val isImage = resolvedMime.startsWith("image/")
        val isVideo = resolvedMime.startsWith("video/")
        val isAudio = resolvedMime.startsWith("audio/")

        val (collectionUri, relativePath) = when {
            isImage -> {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                } else {
                    MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                }
                Pair(uri, Environment.DIRECTORY_PICTURES + "/NexDrop")
            }
            isVideo -> {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                } else {
                    MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                }
                Pair(uri, Environment.DIRECTORY_MOVIES + "/NexDrop")
            }
            isAudio -> {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                } else {
                    MediaStore.Audio.Media.EXTERNAL_CONTENT_URI
                }
                Pair(uri, Environment.DIRECTORY_MUSIC + "/NexDrop")
            }
            else -> {
                val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                } else {
                    MediaStore.Files.getContentUri("external")
                }
                Pair(uri, Environment.DIRECTORY_DOWNLOADS + "/NexDrop")
            }
        }

        val resolver = context.contentResolver
        val contentValues = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, originalFileName)
            put(MediaStore.MediaColumns.MIME_TYPE, resolvedMime)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
        }

        val itemUri = try {
            resolver.insert(collectionUri, contentValues)
        } catch (e: Exception) {
            Log.e(TAG, "Failed inserting record into MediaStore ($collectionUri)", e)
            null
        } ?: return null

        try {
            resolver.openOutputStream(itemUri)?.use { output ->
                FileInputStream(sourceFile).use { input ->
                    input.copyTo(output)
                }
                output.flush()
            }

            // Mark IS_PENDING as 0 upon successful completion on Android 10+
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                contentValues.clear()
                contentValues.put(MediaStore.MediaColumns.IS_PENDING, 0)
                resolver.update(itemUri, contentValues, null, null)
            }

            // Trigger MediaScanner for Gallery/Photos visibility
            try {
                MediaScannerConnection.scanFile(
                    context,
                    arrayOf(sourceFile.absolutePath),
                    arrayOf(resolvedMime),
                    null
                )
            } catch (_: Exception) {}

            Log.i(TAG, "Successfully saved $originalFileName to MediaStore ($collectionUri): $itemUri")
            return itemUri
        } catch (e: Exception) {
            Log.e(TAG, "Failed writing bytes to MediaStore for $originalFileName", e)
            try {
                resolver.delete(itemUri, null, null)
            } catch (_: Exception) {}
            return null
        }
    }

    fun guessMimeType(fileName: String): String {
        val ext = fileName.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "mp4" -> "video/mp4"
            "mov" -> "video/quicktime"
            "webm" -> "video/webm"
            "mkv" -> "video/x-matroska"
            "mp3" -> "audio/mpeg"
            "wav" -> "audio/wav"
            "m4a" -> "audio/mp4"
            "aac" -> "audio/aac"
            "flac" -> "audio/flac"
            "ogg" -> "audio/ogg"
            "pdf" -> "application/pdf"
            "zip" -> "application/zip"
            "txt" -> "text/plain"
            "doc" -> "application/msword"
            "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            "xls" -> "application/vnd.ms-excel"
            "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            "ppt" -> "application/vnd.ms-powerpoint"
            "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            else -> "application/octet-stream"
        }
    }
}
