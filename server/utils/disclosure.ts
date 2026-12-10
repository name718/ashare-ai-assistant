import { getDocumentProxy } from "unpdf";
// Parse only published attachments from explicitly approved disclosure hosts.
const hosts = new Set([
  "static.cninfo.com.cn",
  "dataclouds.cninfo.com.cn",
  "static.sse.com.cn",
  "www.sse.com.cn",
  "disc.static.szse.cn",
]);
const excerpts = new Map<string, string>();
export async function disclosureExcerpt(link: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return "";
  }
  if (
    !hosts.has(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    !["http:", "https:"].includes(url.protocol) ||
    !url.pathname.toLowerCase().endsWith(".pdf")
  )
    return "";
  url.protocol = "https:";
  const id = url.href,
    hit = excerpts.get(id);
  if (hit !== undefined) return hit;
  try {
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (
      !response.ok ||
      !response.body ||
      Number(response.headers.get("content-length")) > 3000000
    )
      return "";
    const reader = response.body.getReader(),
      chunks: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 3000000) {
        await reader.cancel();
        return "";
      }
      chunks.push(value);
    }
    const pdf = await getDocumentProxy(new Uint8Array(Buffer.concat(chunks)), {
      isEvalSupported: false,
    });
    try {
      let text = "";
      for (
        let n = 1;
        n <= Math.min(pdf.numPages, 2) && text.length < 2000;
        n++
      ) {
        const page = await pdf.getPage(n),
          content = await page.getTextContent();
        text += content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ");
      }
      text = text.replace(/\s+/g, " ").trim().slice(0, 2000);
      if (excerpts.size > 200) excerpts.clear();
      excerpts.set(id, text);
      return text;
    } finally {
      await pdf.destroy();
    }
  } catch {
    return "";
  }
}
