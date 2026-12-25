/**
 * Text with formatting, kept as the JSON of Tiptap (ProseMirror): the same that Zenith's own editing panel writes. A
 * text with something this editor does not know is shown to read and never written over.
 */
import { getSchema, mergeAttributes } from "@tiptap/core";
import { Link } from "@tiptap/extension-link";
import { OrderedList } from "@tiptap/extension-list";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { StarterKit } from "@tiptap/starter-kit";
import { Node as Doc } from "@tiptap/pm/model";
import { useAtomValue } from "jotai";
import { useId, useMemo, useState } from "react";
import { Alert, Button, Field, IconButton, Input, Toolbar, ToolbarGroup, ToolbarSeparator } from "@zuccadev-labs/zuix/zui";
import { Ask } from "../books/Ask";
import { allowsAtom } from "./model";
import { contentTexts } from "./texts";

const safe = (href: string): boolean => /^(https?:\/\/|mailto:|\/(?!\/)|#)/i.test(href);
/** Only where it goes: how it opens is for the site that shows it. */
const PlainLink = Link.extend({
  addAttributes: () => ({ href: { default: null } }),
  renderHTML: ({ HTMLAttributes }) => ["a", mergeAttributes(HTMLAttributes, { rel: "noopener noreferrer" }), 0],
}).configure({ openOnClick: false, autolink: false, linkOnPaste: true, isAllowedUri: (uri) => !!uri && safe(uri) });
const PlainOrderedList = OrderedList.extend({ addAttributes: () => ({}) });
const EXTENSIONS = [
  StarterKit.configure({
    heading: { levels: [2, 3] },
    link: false,
    orderedList: false,
    code: false,
    codeBlock: false,
    horizontalRule: false,
    strike: false,
    underline: false,
    trailingNode: false,
  }),
  PlainLink,
  PlainOrderedList,
];
const schema = getSchema(EXTENSIONS);

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x);
/** Whether this editor would give the text back exactly as it is. */
export function canEdit(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  try {
    const doc = Doc.fromJSON(schema, value);
    doc.check();
    let known = true;
    doc.descendants((n) => {
      known &&= (n.type.name !== "heading" || n.attrs.level === 2 || n.attrs.level === 3) &&
        n.marks.every((m) => m.type.name !== "link" || safe(String(m.attrs.href)));
    });
    return known && stable(doc.toJSON()) === stable(value);
  } catch {
    return false;
  }
}
/** What a person reads in a text of any editor. */
export function wordsOf(value: unknown): string {
  const out: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (v && typeof v === "object" && depth < 50) {
      for (const [k, x] of Object.entries(v)) {
        if (typeof x !== "string") walk(x, depth + 1);
        else if (["text", "insert", "caption"].includes(k)) out.push(x);
      }
    }
  };
  walk(value, 0);
  return out.join(" ").replace(/<[^>]{0,500}>/g, " ").trim();
}

function LinkAsk({ href, onClose, onDone }: { href: string; onClose: () => void; onDone: (href: string) => void }) {
  const t = contentTexts.useText();
  const [value, setValue] = useState(href);
  const [tried, setTried] = useState(false);
  const wrong = !!value.trim() && !safe(value.trim());
  return (
    <Ask
      title={t("link")}
      hint={t("linkHint")}
      action={t("putLink")}
      onClose={onClose}
      run={async () => {
        setTried(true);
        if (!wrong) onDone(value.trim());
      }}
    >
      <Field label={t("linkAddress")} error={tried && wrong ? t("badLink") : undefined}>
        <Input name="href" inputMode="url" autoCapitalize="none" spellCheck={false} autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} />
      </Field>
    </Ask>
  );
}

export function RichText({ value, onChange, labelledBy, describedBy, invalid }: {
  value: unknown;
  onChange: (value: unknown) => void;
  labelledBy: string;
  describedBy?: string;
  invalid?: boolean;
}) {
  const t = contentTexts.useText();
  const { edit } = useAtomValue(allowsAtom);
  const id = useId();
  const [linking, setLinking] = useState<string | null>(null);
  // What it held when it was opened: later values are the ones this editor writes.
  const [first] = useState(value);
  const known = useMemo(() => canEdit(first), [first]);
  const attributes = {
    id,
    class: "paper",
    role: "textbox",
    "aria-multiline": "true",
    "aria-labelledby": labelledBy,
    ...(describedBy ? { "aria-describedby": describedBy } : {}),
    ...(invalid ? { "aria-invalid": "true" } : {}),
  };
  const editor = useEditor({
    extensions: EXTENSIONS,
    content: known ? (first ?? "") as object : "",
    editable: edit && known,
    // Its styles are in styles.css: the page's policy takes none written by a script.
    injectCSS: false,
    editorProps: { attributes: () => attributes as unknown as Record<string, string> },
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? null : editor.getJSON()),
  });
  const on = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      h2: e.isActive("heading", { level: 2 }),
      h3: e.isActive("heading", { level: 3 }),
      bullet: e.isActive("bulletList"),
      ordered: e.isActive("orderedList"),
      quote: e.isActive("blockquote"),
      link: e.isActive("link"),
      text: !e.state.selection.empty,
    }),
  });
  if (!known) {
    return (
      <div className="rich" aria-labelledby={labelledBy} role="group">
        <Alert tone="info">{t("otherText")}</Alert>
        <p className="prose">{wordsOf(first) || t("emptyData")}</p>
      </div>
    );
  }
  /** The text has the focus before anything changes: Tiptap's own `focus()` waits for a frame, and what is typed meanwhile is lost. */
  const run = () => {
    editor.view.focus();
    return editor.chain();
  };
  const tool = (icon: Parameters<typeof IconButton>[0]["icon"], label: string, active: boolean, act: () => void) => (
    <IconButton icon={icon} label={label} variant="ghost" size="sm" active={active} aria-pressed={active} onClick={act} />
  );
  // zuix has no icon for these two.
  const words = (label: string, active: boolean, act: () => void) => (
    <Button variant="ghost" size="sm" className="rich__words" aria-pressed={active} onClick={act}>{label}</Button>
  );
  return (
    <div className="rich" data-invalid={invalid || undefined}>
      {edit
        ? (
          <Toolbar label={t("formatting")} variant="plain" size="sm" controls={id}>
            <ToolbarGroup label={t("textStyle")}>
              {tool("bold", t("bold"), on.bold, () => run().toggleBold().run())}
              {tool("italic", t("italic"), on.italic, () => run().toggleItalic().run())}
              <IconButton
                icon="link"
                label={t("link")}
                variant="ghost"
                size="sm"
                active={on.link}
                aria-pressed={on.link}
                // A link needs words to be on.
                aria-disabled={!on.link && !on.text || undefined}
                onClick={() => (on.link || on.text) && setLinking(String(editor.getAttributes("link").href ?? ""))}
              />
            </ToolbarGroup>
            <ToolbarSeparator />
            <ToolbarGroup label={t("blocks")}>
              {words(t("heading"), on.h2, () => run().toggleHeading({ level: 2 }).run())}
              {words(t("subheading"), on.h3, () => run().toggleHeading({ level: 3 }).run())}
              {tool("list-bullet", t("bulletList"), on.bullet, () => run().toggleBulletList().run())}
              {tool("numbered-list", t("orderedList"), on.ordered, () => run().toggleOrderedList().run())}
              {tool("chat-bubble-bottom-text", t("quote"), on.quote, () => run().toggleBlockquote().run())}
            </ToolbarGroup>
          </Toolbar>
        )
        : null}
      <EditorContent editor={editor} />
      {linking !== null
        ? (
          <LinkAsk
            href={linking}
            onClose={() => setLinking(null)}
            onDone={(href) => {
              setLinking(null);
              const chain = run().extendMarkRange("link");
              (href ? chain.setLink({ href }) : chain.unsetLink()).run();
            }}
          />
        )
        : null}
    </div>
  );
}
