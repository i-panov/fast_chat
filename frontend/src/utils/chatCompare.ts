// Compatibility re-export: the comparator lives in @fastchat/shared so
// storage adapters can sort chats without pulling i18n into their graph.
export { compareChats } from "@fastchat/shared/utils/chatOrder";
