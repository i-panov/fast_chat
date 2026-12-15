// Compatibility entry point: the API client lives in @fastchat/shared; this
// module only wires the web runtime before re-exporting it.
import "./platform/apiRuntime.ts";

export * from "@fastchat/shared/api";
