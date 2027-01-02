/** Preserve underscores in identifiers and escape Markdown and HTML in link text. */
export function markdownLabel(value: string): string {
  return value.replace(/[\\[\]<>|&*~\x60]|(?<!\w)_|_(?!\w)/g, c => "&#" + c.charCodeAt(0) + ";");
}

/** Encode the path components but keep the separators in a repo-relative URL. */
export function relativeLink(rel: string): string {
  return "./" + rel.split("/").map(encodeURIComponent).join("/").replaceAll("(", "%28").replaceAll(")", "%29");
}

/** Match the full generated header before treating a checkout as vefkit output.
 * Compare CRLF checkouts in the same LF form used to render pages and count bytes. */
export function generatedMarkdown(bytes: Buffer, header: string): Buffer | undefined {
  const lf = Buffer.from(header);
  if (bytes.subarray(0, lf.length).equals(lf)) return bytes;
  const crlf = Buffer.from(header.replaceAll("\n", "\r\n"));
  if (!bytes.subarray(0, crlf.length).equals(crlf)) return undefined;
  // Latin-1 maps each byte one to one, so only CRLF pairs change.
  return Buffer.from(bytes.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
}

/** `Title ##` is `Title`. Read from the end: a pattern for this takes quadratic time on a long run of spaces. */
export function withoutClosingHashes(title: string): string {
  let end = title.length;
  while (title[end - 1] === "#") end--;
  return end < title.length && /[ \t]/.test(title[end - 1] ?? "") ? title.slice(0, end).trimEnd() : title;
}
