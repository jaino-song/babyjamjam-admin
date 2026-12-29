import { useState } from "react";

import { extractVariables } from "@/lib/template-utils";
import { useMessageFormStore } from "@/stores/message-form-store";

// 손으로 고친 본문은 고칠 때 보던 문장에만 붙어요. 받는 사람이나 값이 바뀌어 문장이 달라지면 새 문장을
// 보여 주고, 같은 문장으로 돌아오면 고친 글이 다시 나와요.
// 빈 값이 남은 문장은 사람이 바뀌어도 같을 수 있어서, 그때 화면에 있던 번호(없으면 이름)에도 붙여요.
export function useMessageEdit(templateMessage: string, showsName = true) {
  const { name, phone, isLinkPhone } = useMessageFormStore();
  const [edits, setEdits] = useState<ReadonlyMap<string, string>>(() => new Map());
  const isUnfinished = extractVariables(templateMessage).length > 0;
  // 링크 화면의 번호와 번호 화면의 이름은 보이지 않으니 화면에 있는 사람이 아니에요.
  const shownNumber = isUnfinished && !isLinkPhone ? phone.replace(/\D/g, "") : "";
  const shownName = isUnfinished && showsName ? name.trim() : "";
  const keyOf = (...owner: string[]) => JSON.stringify([templateMessage, ...owner]);
  const forAnyone = keyOf();
  const forName = shownName ? keyOf("name", shownName) : forAnyone;
  const forPerson = shownNumber ? keyOf("number", shownNumber) : forName;
  const editMessage = (edited: string) => setEdits((current) => new Map(current).set(forPerson, edited));
  const edited = edits.get(forPerson) ?? edits.get(forName) ?? edits.get(forAnyone);
  return [edited ?? templateMessage, editMessage] as const;
}
