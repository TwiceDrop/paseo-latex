import { createContext, useCallback, useContext, useState, useSyncExternalStore } from "react";
import { createMessageExpansion, type MessageExpansion } from "./message-expansion";

export const MessageExpansionContext = createContext<MessageExpansion | null>(null);

/** One store per viewed agent; switching agents starts with every message collapsed. */
export function useAgentMessageExpansion(agentId: string): MessageExpansion {
  const [owner, setOwner] = useState(() => ({
    agentId,
    expansion: createMessageExpansion(),
  }));
  if (owner.agentId === agentId) return owner.expansion;
  const next = { agentId, expansion: createMessageExpansion() };
  setOwner(next);
  return next.expansion;
}

/** Subscribes one message to its own expanded state. */
export function useMessageExpanded(itemId: string) {
  const expansion = useContext(MessageExpansionContext);
  if (!expansion) throw new Error("Timeline message disclosures require a MessageExpansionContext");
  const subscribe = useCallback(
    (listener: () => void) => expansion.subscribe(itemId, listener),
    [expansion, itemId],
  );
  const getSnapshot = useCallback(() => expansion.isExpanded(itemId), [expansion, itemId]);
  const expanded = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const toggle = useCallback(() => expansion.toggle(itemId), [expansion, itemId]);
  return { expanded, toggle };
}
