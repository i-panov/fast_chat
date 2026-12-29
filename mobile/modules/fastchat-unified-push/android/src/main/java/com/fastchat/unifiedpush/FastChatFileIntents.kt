package com.fastchat.unifiedpush

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import java.io.File

/**
 * Opens and shares locally cached attachment files through a content:// URI.
 * React Native's Share API ignores `url` on Android and expo-file-system's
 * preview infers the MIME type only from the cache filename, so both need an
 * explicit Intent bridge with the server-provided MIME type.
 */
object FastChatFileIntents {
  fun open(context: Context, uriString: String, mimeHint: String): Boolean {
    val intent = buildViewIntent(context, uriString, mimeHint, "Fast Chat") ?: return false
    return try {
      context.startActivity(intent)
      true
    } catch (_: Exception) {
      // Package visibility can hide the package installer from
      // queryIntentActivities even though startActivity resolves it. If the
      // generic VIEW route still fails for an APK, try the dedicated install
      // action before reporting that no handler exists.
      val installIntent = buildInstallIntent(context, uriString)
      if (installIntent == null) {
        false
      } else {
        try {
          context.startActivity(installIntent)
          true
        } catch (_: Exception) {
          false
        }
      }
    }
  }

  private fun buildInstallIntent(context: Context, uriString: String): Intent? {
    val contentUri = toContentUri(context, uriString) ?: return null
    return Intent(Intent.ACTION_INSTALL_PACKAGE).apply {
      data = contentUri
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      clipData = ClipData.newRawUri("Fast Chat", contentUri)
    }
  }

  fun share(
    context: Context,
    uris: List<String>,
    mimeHints: List<String>,
    title: String,
  ): Boolean {
    val resolved = uris.mapIndexedNotNull { index, uriValue ->
      val contentUri = toContentUri(context, uriValue) ?: return@mapIndexedNotNull null
      contentUri to resolveMime(context, contentUri, uriValue, mimeHints.getOrNull(index).orEmpty())
    }
    if (resolved.isEmpty()) return false

    val clip = ClipData.newRawUri(title, resolved.first().first)
    for (index in 1 until resolved.size) {
      clip.addItem(ClipData.Item(resolved[index].first))
    }
    val mimes = resolved.map { it.second }.distinct()
    val mime = if (mimes.size == 1) mimes.first() else "*/*"

    val send = if (resolved.size == 1) {
      Intent(Intent.ACTION_SEND).apply {
        type = mime
        putExtra(Intent.EXTRA_STREAM, resolved.first().first)
      }
    } else {
      Intent(Intent.ACTION_SEND_MULTIPLE).apply {
        type = mime
        putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(resolved.map { it.first }))
      }
    }
    send.clipData = clip
    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    grantToHandlers(context, send, resolved.map { it.first })

    return try {
      val chooser = Intent.createChooser(send, title.ifBlank { null }).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        clipData = clip
      }
      context.startActivity(chooser)
      true
    } catch (_: Exception) {
      false
    }
  }

  fun buildViewIntent(
    context: Context,
    uriString: String,
    mimeHint: String,
    title: String,
  ): Intent? {
    val contentUri = toContentUri(context, uriString) ?: return null
    val mime = resolveMime(context, contentUri, uriString, mimeHint)
    val intent = Intent(Intent.ACTION_VIEW).apply {
      setDataAndType(contentUri, mime)
      addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
      clipData = ClipData.newRawUri(title, contentUri)
    }
    // Do not reject the intent when queryIntentActivities is empty: Android
    // package visibility can hide a valid handler (notably the package
    // installer) from the query while startActivity still resolves it. The
    // explicit intent flag and ClipData already grant the URI permission.
    val handlers = context.packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
    handlers.forEach { handler ->
      try {
        context.grantUriPermission(
          handler.activityInfo.packageName,
          contentUri,
          Intent.FLAG_GRANT_READ_URI_PERMISSION,
        )
      } catch (_: Exception) {
        // Some handlers cannot accept URI grants; the Intent flag still applies.
      }
    }
    return intent
  }

  fun toContentUri(context: Context, uriString: String): Uri? {
    val parsed = Uri.parse(uriString)
    val authority = "${context.packageName}.fastchat.files"
    if (parsed.scheme == "content") {
      // Only accept our own FileProvider URIs; never forward an arbitrary
      // content:// URI supplied by JS or a file name.
      return if (parsed.authority == authority) parsed else null
    }
    val path = if (parsed.scheme == "file") parsed.path ?: uriString else uriString
    val file = File(path)
    if (!file.exists()) return null
    return try {
      FileProvider.getUriForFile(context, authority, file)
    } catch (_: Exception) {
      null
    }
  }

  private fun grantToHandlers(context: Context, intent: Intent, uris: List<Uri>) {
    val handlers = context.packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
    for (handler in handlers) {
      for (uri in uris) {
        try {
          context.grantUriPermission(
            handler.activityInfo.packageName,
            uri,
            Intent.FLAG_GRANT_READ_URI_PERMISSION,
          )
        } catch (_: Exception) {
          // Best-effort for chooser targets.
        }
      }
    }
  }

  private fun resolveMime(
    context: Context,
    contentUri: Uri,
    originalUri: String,
    mimeHint: String,
  ): String {
    val parsed = Uri.parse(originalUri)
    val path = parsed.path ?: originalUri
    val extension = path.substringAfterLast('.', "").lowercase()
    if (extension.isNotEmpty()) {
      // Prefer the real filename extension: ZIP-based formats (APK, DOCX,
      // XLSX, PPTX, EPUB) are sniffed as application/zip on the server.
      val fromExt = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
      if (!fromExt.isNullOrBlank()) return fromExt
    }
    val hint = mimeHint.substringBefore(';').trim()
    if (hint.isNotEmpty() && hint != "application/octet-stream" && hint != "*/*") return hint
    val resolved = try {
      context.contentResolver.getType(contentUri)
    } catch (_: Exception) {
      null
    }
    if (!resolved.isNullOrBlank()) return resolved
    return "*/*"
  }
}
