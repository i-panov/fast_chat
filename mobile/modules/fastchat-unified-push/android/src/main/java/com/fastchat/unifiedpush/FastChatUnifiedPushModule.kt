package com.fastchat.unifiedpush

import android.content.Context
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.unifiedpush.android.connector.FailedReason
import org.unifiedpush.android.connector.INSTANCE_DEFAULT
import org.unifiedpush.android.connector.PushService
import org.unifiedpush.android.connector.UnifiedPush
import org.unifiedpush.android.connector.data.PushEndpoint
import org.unifiedpush.android.connector.data.PushMessage
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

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
      UnifiedPush.getDistributors(context)
    }

    Function("getSavedDistributor") {
      val context = appContext.reactContext?.applicationContext ?: return@Function null as String?
      UnifiedPush.getSavedDistributor(context)?.takeIf { it.isNotBlank() }
    }

    Function("getAckDistributor") {
      val context = appContext.reactContext?.applicationContext ?: return@Function null as String?
      UnifiedPush.getAckDistributor(context)?.takeIf { it.isNotBlank() }
    }

    Function("getDeviceProfile") {
      val context = appContext.reactContext?.applicationContext
        ?: return@Function null as Map<String, Any?>?
      val activityManager =
        context.getSystemService(Context.ACTIVITY_SERVICE) as? android.app.ActivityManager
      val memoryInfo = android.app.ActivityManager.MemoryInfo()
      activityManager?.getMemoryInfo(memoryInfo)
      val totalMem = if (memoryInfo.totalMem > 0) memoryInfo.totalMem else 0L
      mapOf(
        "cores" to Runtime.getRuntime().availableProcessors(),
        "totalMemMb" to (totalMem / (1024 * 1024)).toDouble(),
      )
    }

    Function("consumeCallAction") { callId: String, action: String, nonce: String ->
      val context = appContext.reactContext?.applicationContext ?: return@Function false
      FastChatNotificationActions.consume(context, nonce, callId, action)
    }

    Function("getPayloadSecret") {
      val context = appContext.reactContext?.applicationContext ?: return@Function null as String?
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        .getString(KEY_PAYLOAD_SECRET, null)
        ?.takeIf { it.isNotBlank() }
    }

    AsyncFunction("setPayloadSecret") { secret: String?, promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) {
        promise.reject(CodedException("RN_CONTEXT_MISSING", "React context is not available", null))
        return@AsyncFunction
      }
      val value = secret?.trim().orEmpty()
      if (value.isNotEmpty()) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
          .edit()
          .putString(KEY_PAYLOAD_SECRET, value)
          .apply()
      }
      promise.resolve(null)
    }

    Function("getStoredEndpoint") {
      val context = appContext.reactContext?.applicationContext ?: return@Function null
      // The endpoint belongs to the saved subscription, not to whether a
      // distributor is currently selected: after a process restart or a
      // distributor restore the connector may still deliver this endpoint.
      val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
      val url = prefs.getString(KEY_URL, null)?.takeIf { it.isNotBlank() } ?: return@Function null
      mapOf(
        "url" to url,
        "pubKey" to prefs.getString(KEY_PUBKEY, null),
        "auth" to prefs.getString(KEY_AUTH, null),
        "distributor" to prefs.getString(KEY_DISTRIBUTOR, null),
      )
    }

    AsyncFunction("register") { distributor: String?, vapid: String?, promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) {
        promise.reject(CodedException("RN_CONTEXT_MISSING", "React context is not available", null))
        return@AsyncFunction
      }
      val installed = UnifiedPush.getDistributors(context)
      val requested = distributor?.takeIf { it.isNotBlank() && it in installed }
      val saved = UnifiedPush.getSavedDistributor(context)?.takeIf { it.isNotBlank() && it in installed }
      // Never silently promote an arbitrary installed app into the push
      // channel. Use an explicit/saved choice, or ntfy when present; otherwise
      // ask the user to pick a distributor.
      val distributorToUse =
        requested
          ?: saved
          ?: installed.firstOrNull { it == NTFY_PACKAGE }
      if (distributorToUse == null) {
        if (installed.isNotEmpty()) {
          android.util.Log.w(
            "FastChatPush",
            "No explicit UnifiedPush distributor selected; installed: ${installed.joinToString()}",
          )
          promise.reject(
            CodedException(
              "NO_DISTRIBUTOR_SELECTED",
              "Choose a UnifiedPush distributor before connecting",
              null,
            ),
          )
        } else {
          promise.reject(CodedException("NO_DISTRIBUTOR", "No UnifiedPush distributor is installed", null))
        }
        return@AsyncFunction
      }
      UnifiedPush.saveDistributor(context, distributorToUse)
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        .edit()
        .putString(KEY_DISTRIBUTOR, distributorToUse)
        .apply()
      val vapidToUse = vapid?.takeIf { it.isNotBlank() }
      try {
        UnifiedPush.register(
          context,
          INSTANCE_DEFAULT,
          null,
          vapidToUse,
        )
      } catch (e: UnifiedPush.VapidNotValidException) {
        promise.reject(CodedException("VAPID_INVALID", "VAPID public key must be 87-char base64url", e))
        return@AsyncFunction
      }
      promise.resolve(null)
    }

    AsyncFunction("openDistributor") { distributor: String?, promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) {
        promise.reject(CodedException("RN_CONTEXT_MISSING", "React context is not available", null))
        return@AsyncFunction
      }
      val installed = UnifiedPush.getDistributors(context)
      val target = distributor?.takeIf { it.isNotBlank() && it in installed }
        ?: UnifiedPush.getSavedDistributor(context)?.takeIf { it.isNotBlank() && it in installed }
        ?: installed.firstOrNull { it == NTFY_PACKAGE }
      if (target == null) {
        if (installed.isNotEmpty()) {
          android.util.Log.w(
            "FastChatPush",
            "No explicit UnifiedPush distributor selected; not opening arbitrary app",
          )
        }
        promise.reject(CodedException("NO_DISTRIBUTOR", "No UnifiedPush distributor is installed", null))
        return@AsyncFunction
      }
      val launchIntent = context.packageManager.getLaunchIntentForPackage(target)
      if (launchIntent == null) {
        promise.reject(CodedException("NO_LAUNCH_INTENT", "Distributor has no launchable activity", null))
        return@AsyncFunction
      }
      launchIntent.addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(launchIntent)
      promise.resolve(true)
    }

    AsyncFunction("computeWaveform") { uri: String, bars: Int ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) {
        emptyList<Double>()
      } else {
        FastChatWaveform.compute(context, uri, bars)
      }
    }

    AsyncFunction("unregister") { promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      UnifiedPush.unregister(context, INSTANCE_DEFAULT)
      context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
      promise.resolve(null)
    }

    // The alias map is decrypted in JS with the account key and mirrored here
    // so the PushService process can rename the sender even while the app is
    // killed (when JS cannot decrypt anything).
    AsyncFunction("setContactAliases") { aliases: Map<String, Any?>, promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context == null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      val editor = context.getSharedPreferences(ALIASES_PREFS, Context.MODE_PRIVATE).edit().clear()
      for ((contactId, rawAlias) in aliases) {
        val alias = (rawAlias as? String)?.trim().orEmpty()
        if (contactId.isNotBlank() && alias.isNotEmpty()) {
          editor.putString(contactId, alias)
        }
      }
      editor.apply()
      promise.resolve(null)
    }

    AsyncFunction("clearContactAliases") { promise: Promise ->
      val context = appContext.reactContext?.applicationContext
      if (context != null) {
        context.getSharedPreferences(ALIASES_PREFS, Context.MODE_PRIVATE).edit().clear().apply()
      }
      promise.resolve(null)
    }
  }

  companion object {
    internal const val PREFS = "fastchat_unifiedpush"
    internal const val ALIASES_PREFS = "fastchat_contact_aliases"
    internal const val KEY_URL = "endpoint_url"
    internal const val KEY_PUBKEY = "endpoint_pubkey"
    internal const val KEY_AUTH = "endpoint_auth"
    internal const val KEY_DISTRIBUTOR = "endpoint_distributor"
    internal const val KEY_PAYLOAD_SECRET = "endpoint_payload_secret"
    private const val NTFY_PACKAGE = "io.heckel.ntfy"
  }
}

class FastChatUnifiedPushService : PushService() {
  override fun onNewEndpoint(endpoint: PushEndpoint, instance: String) {
    val context = applicationContext
    val distributor = UnifiedPush.getAckDistributor(context)?.takeIf { it.isNotBlank() }
      ?: UnifiedPush.getSavedDistributor(context)?.takeIf { it.isNotBlank() }
    context.getSharedPreferences(FastChatUnifiedPushModule.PREFS, Context.MODE_PRIVATE)
      .edit()
      .putString(FastChatUnifiedPushModule.KEY_URL, endpoint.url)
      .putString(FastChatUnifiedPushModule.KEY_PUBKEY, endpoint.pubKeySet?.pubKey)
      .putString(FastChatUnifiedPushModule.KEY_AUTH, endpoint.pubKeySet?.auth)
      .apply {
        if (distributor != null) putString(FastChatUnifiedPushModule.KEY_DISTRIBUTOR, distributor)
      }
      .apply()
    FastChatUnifiedPushBus.emit("endpoint", endpointEvent(endpoint, distributor))
  }

  override fun onMessage(message: PushMessage, instance: String) {
    val text = String(message.content, Charsets.UTF_8)
    val secret = applicationContext
      .getSharedPreferences(FastChatUnifiedPushModule.PREFS, Context.MODE_PRIVATE)
      .getString(FastChatUnifiedPushModule.KEY_PAYLOAD_SECRET, null)
    val payload = FastChatUnifiedPushModule.parsePayload(text, secret)
    if (payload != null) {
      FastChatNotice.show(applicationContext, payload)
    }
    FastChatUnifiedPushBus.emit("message", payload ?: mapOf("raw" to text))
  }

  override fun onRegistrationFailed(reason: FailedReason, instance: String) {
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
    private fun endpointEvent(endpoint: PushEndpoint, distributor: String?): Map<String, Any?> = mapOf(
      "url" to endpoint.url,
      "pubKey" to endpoint.pubKeySet?.pubKey,
      "auth" to endpoint.pubKeySet?.auth,
      "distributor" to distributor,
    )

    private val B64_FLAGS = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP

    internal fun parsePayload(text: String, secret: String?): Map<String, String>? {
      return try {
        if (secret.isNullOrEmpty()) return null
        val envelope = org.json.JSONObject(text)
        val payloadB64 = envelope.optString("payload")
        val signatureB64 = envelope.optString("signature")
        if (payloadB64.isEmpty() || signatureB64.isEmpty()) return null
        val payloadBytes = Base64.decode(payloadB64, B64_FLAGS)
        val signatureBytes = Base64.decode(signatureB64, B64_FLAGS)
        val keyBytes = Base64.decode(secret, B64_FLAGS)
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(keyBytes, "HmacSHA256"))
        if (!MessageDigest.isEqual(mac.doFinal(payloadBytes), signatureBytes)) return null
        val obj = org.json.JSONObject(String(payloadBytes, Charsets.UTF_8))
        val data = obj.optJSONObject("data")
        val chatId = data?.optString("chatId").orEmpty()
        val messageId = data?.optString("messageId").orEmpty()
        val threadId = data?.optString("threadId").orEmpty()
        val callId = data?.optString("callId").orEmpty()
        val rawCallKind = data?.optString("callKind").orEmpty()
        // The push transport is untrusted: drop payloads with malformed ids
        // or an unknown call kind instead of turning them into actions.
        for (value in listOf(chatId, messageId, threadId, callId)) {
          if (value.isNotEmpty() && !SAFE_ID.matches(value)) return null
        }
        val callKind = if (rawCallKind == "direct" || rawCallKind == "group") rawCallKind else ""
        if (callId.isNotEmpty() && callKind.isEmpty()) return null
        mapOf(
          "title" to obj.optString("title").take(200),
          "body" to obj.optString("body").take(2000),
          "tag" to obj.optString("tag").take(128),
          "chatId" to chatId,
          "messageId" to messageId,
          "threadId" to threadId,
          "callId" to callId,
          "callKind" to callKind,
          "chatName" to data?.optString("chatName").orEmpty().take(200),
          "fromId" to data?.optString("fromId").orEmpty().take(128),
          "fromNick" to data?.optString("fromNick").orEmpty().take(200),
        )
      } catch (_: Exception) {
        null
      }
    }

    private val SAFE_ID = Regex("[A-Za-z0-9_-]{1,128}")
  }
}
