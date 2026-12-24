package com.fastchat.unifiedpush

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class FastChatDownloadsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FastChatDownloads")

    Function("showDownloadProgress") { key: String, title: String, text: String, progress: Double, indeterminate: Boolean ->
      val context = appContext.reactContext?.applicationContext ?: return@Function false
      FastChatDownloadNotice.showProgress(context, key, title, text, progress, indeterminate)
    }

    Function("completeDownload") { key: String, title: String, text: String, uri: String, mimeType: String ->
      val context = appContext.reactContext?.applicationContext ?: return@Function false
      FastChatDownloadNotice.complete(context, key, title, text, uri, mimeType)
    }

    Function("hideDownload") { key: String ->
      val context = appContext.reactContext?.applicationContext
      if (context != null) FastChatDownloadNotice.hide(context, key)
    }

    AsyncFunction("openFile") { uri: String, mimeType: String, promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) {
        promise.resolve(false)
        return@AsyncFunction
      }
      promise.resolve(FastChatFileIntents.open(context, uri, mimeType))
    }

    AsyncFunction("shareFiles") { uris: List<String>, mimeTypes: List<String>, title: String, promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) {
        promise.resolve(false)
        return@AsyncFunction
      }
      promise.resolve(FastChatFileIntents.share(context, uris, mimeTypes, title))
    }
  }
}
