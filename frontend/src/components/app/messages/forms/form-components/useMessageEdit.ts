import { useState } from "react";

// 손으로 고친 본문은 고칠 때 보던 문장에만 붙어요. 받는 사람이나 값이 바뀌어 문장이 달라지면 새 문장을
// 보여 주고, 같은 문장으로 돌아오면 고친 글이 다시 나와요.
export function useMessageEdit(templateMessage: string) {
  const [edits, setEdits] = useState<ReadonlyMap<string, string>>(() => new Map());
  const editMessage = (edited: string) => setEdits((current) => new Map(current).set(templateMessage, edited));
  return [edits.get(templateMessage) ?? templateMessage, editMessage] as const;
}
