package com.fastchat.unifiedpush

import android.content.Context
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage

object FastChatUnifiedPushBus {
  @Volatile
  var module: FastChatUnifiedPushModule? = null

  fun emit(name: String, body: Map<String, Any?>) {
    module?.sendEvent(name, body)
  }

  fun clear(expected: FastChatUnifiedPushModule) {
    if (module === expected) module = null
  }
}

class FastChatUnifiedPushModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("FastChatUnifiedPush")

    Events("endpoint", "message", "registrationFailed", "unregistered")

    OnCreate {
      FastChatUnifiedPushBus.module = this@FastChatUnifiedPushModule
    }

    OnDestroy {
      FastChatUnifiedPushBus.clear(this@FastChatUnifiedPushModule)
    }

    Function("getDistributors") {
      val context = appContext.reactContext?.applicationContext ?: return@Function emptyList<String>()
      org.unifiedpush.android.connector.UnifiedPush.getDistributors(context)
    }

    Function("getSavedDistributor") {
      val context = appContext.reactContext?.applicationContext ?: return@Function null as String?
      org.unifiedpush.android.connector.UnifiedPush.getSavedDistributor(context)
    }

    Function("getAckDistributor") {
      val context = appContext.reactContext?.applicationContext ?: return@Function null as String?
      org.unifiedpush.android.connector.UnifiedPush.getAckDistributor(context)
    }

    Function("getStoredEndpoint") {
      val context = appContext.reactContext?.applicationContext ?: return@Function null
      val distributor = org.unifiedpush.android.connector.UnifiedPush.getSavedDistributor(context)
      if (distributor == null) {
        return@Function null
      }
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val url = prefs.getString(KEY_URL, null) ?: return@Function null
      mapOf(
        "url" to url,
        "pubKey" to prefs.getString(KEY_PUBKEY, null),
        "auth" to prefs.getString(KEY_AUTH, null),
      )
    }

    AsyncFunction("register") { distributor: String?, vapid: String?, promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      val activity = appContext.currentActivity
      if (context == null) {
        promise.reject(CodedException("RN_CONTEXT_MISSING", "React context is not available", null))
        return@AsyncFunction
      }
      if (activity == null) {
        promise.reject(CodedException("NO_ACTIVITY", "UnifiedPush registration needs a foreground activity", null))
        return@AsyncFunction
      }
      val distributorToUse =
        distributor?.takeIf { it.isNotBlank() }
          ?: org.unifiedpush.android.connector.UnifiedPush.getSavedDistributor(context)
          ?: org.unifiedpush.android.connector.UnifiedPush.getDistributors(context).firstOrNull()
      if (distributorToUse == null) {
        promise.reject(CodedException("NO_DISTRIBUTOR", "No UnifiedPush distributor is installed", null))
        return@AsyncFunction
      }
      org.unifiedpush.android.connector.UnifiedPush.saveDistributor(context, distributorToUse)
      val vapidToUse = vapid?.takeIf { it.isNotBlank() }
      try {
        org.unifiedpush.android.connector.UnifiedPush.register(
          context,
          org.unifiedpush.android.connector.ConstantsKt.INSTANCE_DEFAULT,
          null,
          vapidToUse,
        )
      } catch (e: org.unifiedpush.android.connector.UnifiedPush.VapidNotValidException) {
        promise.reject(CodedException("VAPID_INVALID", "VAPID public key must be 87-char base64url", e))
        return@AsyncFunction
      }
      promise.resolve(null)
    }

    AsyncFunction("unregister") { promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      org.unifiedpush.android.connector.UnifiedPush.unregister(context)
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
      promise.resolve(null)
    }
  }

  companion object {
    internal const val PREFS = "fastchat_unifiedpush"
    internal const val KEY_URL = "endpoint_url"
    internal const val KEY_PUBKEY = "endpoint_pubkey"
    internal const val KEY_AUTH = "endpoint_auth"
  }
}

class FastChatUnifiedPushService : PushService() {
  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
    getSharedPreferences(FastChatUnifiedPushModule.PREFS, Context.MODE_PRIVATE)
      .edit()
      .putString(FastChatUnifiedPushModule.KEY_URL, endpoint.url)
      .putString(FastChatUnifiedPushModule.KEY_PUBKEY, endpoint.pubKeySet?.pubKey)
      .putString(FastChatUnifiedPushModule.KEY_AUTH, endpoint.pubKeySet?.auth)
      .apply()
    FastChatUnifiedPushBus.emit("endpoint", endpointEvent(endpoint))
  }

  override fun onMessage(message: PushMessage, instance: String) {
    val text = String(message.content, Charsets.UTF_8)
    val payload = parsePayload(text)
    if (payload != null) {
      FastChatNotice.show(applicationContext, payload)
    }
    FastChatUnifiedPushBus.emit("message", payload ?: mapOf("raw" to text))
  }

  override fun onRegistrationFailed(reason: org.unifiedpush.android.connector.FailedReason, instance: String) {
    FastChatUnifiedPushBus.emit(
      "registrationFailed",
      mapOf("reason" to reason.name),
    )
  }

  override fun onUnregistered(instance: String) {
    getSharedPreferences(FastChatUnifiedPushModule.PREFS, Context.MODE_PRIVATE)
      .edit()
      .clear()
      .apply()
    FastChatUnifiedPushBus.emit("unregistered", emptyMap<String, String>())
  }

  companion object {
    private fun endpointEvent(endpoint: PushEndpoint): Map<String, Any?> = mapOf(
      "url" to endpoint.url,
      "pubKey" to endpoint.pubKeySet?.pubKey,
      "auth" to endpoint.pubKeySet?.auth,
    )

    private fun parsePayload(text: String): Map<String, String>? {
      return try {
        val obj = org.json.JSONObject(text)
        val data = obj.optJSONObject("data")
        mapOf(
          "title" to obj.optString("title"),
          "body" to obj.optString("body"),
          "tag" to obj.optString("tag"),
          "chatId" to data?.optString("chatId").orEmpty(),
          "messageId" to data?.optString("messageId").orEmpty(),
          "threadId" to data?.optString("threadId").orEmpty(),
          "callId" to data?.optString("callId").orEmpty(),
          "callKind" to data?.optString("callKind").orEmpty(),
          "chatName" to data?.optString("chatName").orEmpty(),
          "fromId" to data?.optString("fromId").orEmpty(),
          "fromNick" to data?.optString("fromNick").orEmpty(),
        )
      } catch (_: Exception) {
        null
      }
    }
  }
}
