import { useRouter } from "next/navigation";
import { useAsk } from "@/lib/ask/AskContext";
import { ASK_ROOM } from "@/lib/utils/paths";

/** Leads to Ask, ready for a new question about one file, or with null about all of them. */
export function useAskAbout(): (docId: string | null) => void {
  const router = useRouter();
  const { conversation, busy, clear, setLookIn, chooseLookIn } = useAsk();
  return (docId) => {
    if (docId !== null) setLookIn(docId);
    else {
      chooseLookIn(null);
      // A follow-up would look where the conversation on screen does. An answer on its way is not given up for it.
      if (conversation && !busy) clear();
    }
    router.push(ASK_ROOM);
  };
}
