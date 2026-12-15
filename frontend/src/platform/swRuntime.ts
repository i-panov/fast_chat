import { configureShared } from "@fastchat/shared/runtime";
import { webStorage } from "./storage.ts";

// Minimal port wiring for the service worker entry. Background outbox imports
// shared tombstone storage, which resolves metaRepo through the runtime; the
// worker must configure that port without pulling window-only modules in.
configureShared({ storage: webStorage });
