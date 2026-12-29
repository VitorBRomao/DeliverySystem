import { formatRichHistoryHtml } from "../lib/richText";

interface RichTextProps {
  text: string;
  className?: string;
  as?: "span" | "div";
}

export function RichText({ text, className = "", as = "span" }: RichTextProps) {
  const html = formatRichHistoryHtml(text);
  const Tag = as;
  return (
    <Tag
      className={className ? `rich-text ${className}` : "rich-text"}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
