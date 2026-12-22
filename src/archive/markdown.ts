/** Preserve underscores in identifiers and escape Markdown and HTML in link text. */
export function markdownLabel(value: string): string {
  return value.replace(/[\\[\]<>|&*~\x60]|(?<!\w)_|_(?!\w)/g, c => "&#" + c.charCodeAt(0) + ";");
}

/** Encode the path components but keep the separators in a repo-relative URL. */
export function relativeLink(rel: string): string {
  return "./" + rel.split("/").map(encodeURIComponent).join("/").replaceAll("(", "%28").replaceAll(")", "%29");
}
