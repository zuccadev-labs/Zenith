import { useEffect, useState } from "react";
import { SearchInput } from "@zuccadev-labs/zuix/zui";
import { texts } from "../i18n";

/** What is typed is asked for once the person stops, and follows what is changed elsewhere. */
export function Search({ value, label, onChange }: { value: string; label: string; onChange: (q: string) => void }) {
  const t = texts.useText();
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    setText(value);
  }
  useEffect(() => {
    if (text === value) return;
    const wait = setTimeout(() => onChange(text), 300);
    return () => clearTimeout(wait);
  }, [text, value, onChange]);
  return <SearchInput value={text} onValueChange={setText} maxLength={200} aria-label={label} placeholder={t("search")} />;
}
