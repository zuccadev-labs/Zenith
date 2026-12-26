/**
 * @module @zenith/traits/calendar/webdav
 *
 * The little XML that WebDAV answers need: elements with their namespace, and text. What a server sends is not trusted:
 * a DOCTYPE is refused (so there are no entities to expand), and depth and elements have a limit.
 */
export interface XmlNode {
  /** `{namespace}name`, whatever prefix the server used. */
  name: string;
  children: XmlNode[];
  text: string;
}

const MAX_DEPTH = 40;
const MAX_NODES = 500_000;
const NAMED: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export class XmlError extends Error {}

const unescape = (s: string): string =>
  s.replace(/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-z]{2,4}));/g, (all, dec, hex, name) => {
    if (name) return NAMED[name] ?? all;
    const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });

const ATTRIBUTE = /([^\s=/>"']+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** The root element of `xml`. */
export function parseXml(xml: string): XmlNode {
  type Scope = Record<string, string>;
  const top: XmlNode = { name: "", children: [], text: "" };
  const stack: Array<{ node: XmlNode; tag: string; ns: Scope }> = [
    { node: top, tag: "", ns: Object.create(null) },
  ];
  let at = 0, nodes = 0;
  const until = (end: string, from: number) => {
    const i = xml.indexOf(end, from);
    if (i < 0) throw new XmlError("The XML is cut.");
    return i;
  };
  while (at < xml.length) {
    const open = stack[stack.length - 1];
    const lt = xml.indexOf("<", at);
    if (lt < 0) break;
    if (lt > at) open.node.text += unescape(xml.slice(at, lt));
    if (xml.startsWith("<!--", lt)) {
      at = until("-->", lt + 4) + 3;
    } else if (xml.startsWith("<![CDATA[", lt)) {
      const end = until("]]>", lt + 9);
      open.node.text += xml.slice(lt + 9, end);
      at = end + 3;
    } else if (xml.startsWith("<?", lt)) {
      at = until("?>", lt + 2) + 2;
    } else if (xml.startsWith("<!", lt)) {
      throw new XmlError("The XML has a DOCTYPE.");
    } else if (xml.startsWith("</", lt)) {
      const end = until(">", lt);
      if (stack.length === 1 || xml.slice(lt + 2, end).trim() !== open.tag) {
        throw new XmlError("The XML is not well formed.");
      }
      stack.pop();
      at = end + 1;
    } else {
      const end = until(">", lt);
      const closed = xml[end - 1] === "/";
      const inside = xml.slice(lt + 1, closed ? end - 1 : end);
      if (inside.length > 10_000) throw new XmlError("The XML is too large.");
      const tag = inside.split(/[\s/]/, 1)[0];
      const ns: Scope = Object.create(open.ns);
      for (const m of inside.slice(tag.length).matchAll(ATTRIBUTE)) {
        if (m[1] === "xmlns") ns[""] = unescape(m[2] ?? m[3]);
        else if (m[1].startsWith("xmlns:")) ns[m[1].slice(6)] = unescape(m[2] ?? m[3]);
      }
      const colon = tag.indexOf(":");
      const prefix = colon < 0 ? "" : tag.slice(0, colon);
      const node: XmlNode = {
        name: `{${ns[prefix] ?? ""}}${tag.slice(colon + 1)}`,
        children: [],
        text: "",
      };
      if (++nodes > MAX_NODES || stack.length > MAX_DEPTH) {
        throw new XmlError("The XML is too large.");
      }
      open.node.children.push(node);
      if (!closed) stack.push({ node, tag, ns });
      at = end + 1;
    }
  }
  if (stack.length !== 1 || top.children.length !== 1) throw new XmlError("The XML is cut.");
  return top.children[0];
}

export const DAV = "{DAV:}";
export const CALDAV = "{urn:ietf:params:xml:ns:caldav}";
export const CALSERVER = "{http://calendarserver.org/ns/}";

export const childOf = (node: XmlNode | undefined, name: string): XmlNode | undefined =>
  node?.children.find((c) => c.name === name);

const statusOf = (node: XmlNode | undefined): number =>
  Number(/^\s*HTTP\/[\d.]+\s+(\d{3})/.exec(node?.text ?? "")?.[1] ?? 0);

/** One `response` of a multistatus: its address, its own status (0 when it has none) and the properties it has. */
export interface DavResponse {
  href: string;
  status: number;
  props: Map<string, XmlNode>;
}

/** The responses of a 207, and its `sync-token`. */
export function multistatus(xml: string): { responses: DavResponse[]; syncToken?: string } {
  const root = parseXml(xml);
  if (root.name !== `${DAV}multistatus`) throw new XmlError("The answer is not a multistatus.");
  const responses: DavResponse[] = [];
  for (const r of root.children) {
    if (r.name !== `${DAV}response`) continue;
    const props = new Map<string, XmlNode>();
    for (const stat of r.children.filter((c) => c.name === `${DAV}propstat`)) {
      const status = statusOf(childOf(stat, `${DAV}status`));
      if (status && status !== 200) continue;
      for (const p of childOf(stat, `${DAV}prop`)?.children ?? []) props.set(p.name, p);
    }
    responses.push({
      href: childOf(r, `${DAV}href`)?.text.trim() ?? "",
      status: statusOf(childOf(r, `${DAV}status`)),
      props,
    });
  }
  const syncToken = childOf(root, `${DAV}sync-token`)?.text.trim();
  return { responses, ...(syncToken ? { syncToken } : {}) };
}

/** Text inside an element of a request. */
export const xmlText = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
