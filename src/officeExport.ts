import { invoke } from "@tauri-apps/api/core";
import JSZip from "jszip";
import { desktop } from "./api";
import { renderMarkdown } from "./markdown";
import { pdfFilename } from "./pdfFilename";

type Options = {
  format: "docx" | "pptx";
  marp: boolean;
  text: string;
  folder: string;
  notePath: string;
  library: string | null;
  signal: AbortSignal;
};

const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const contentTypes = "http://schemas.openxmlformats.org/package/2006/content-types";
const relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function escapeXml(text: string) {
  return text.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function wordRun(text: string, properties = "") {
  const parts = text.split(/\r?\n/).map((line) => `<w:t xml:space="preserve">${escapeXml(line)}</w:t>`);
  return `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ""}${parts.join("<w:br/>")}</w:r>`;
}

function wordRuns(node: Node, inherited = ""): string {
  if (node.nodeType === Node.TEXT_NODE) return wordRun(node.textContent ?? "", inherited);
  if (!(node instanceof Element) || node.tagName === "SCRIPT" || node.tagName === "STYLE") return "";
  if (node.tagName === "BR") return "<w:r><w:br/></w:r>";
  if (node instanceof HTMLImageElement) return wordRun(`[Image: ${node.alt || "image"}]`);
  const style: Record<string, string> = {
    B: "<w:b/>", STRONG: "<w:b/>", EM: "<w:i/>", I: "<w:i/>",
    S: "<w:strike/>", DEL: "<w:strike/>",
    CODE: '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>',
  };
  return Array.from(node.childNodes, (child) => wordRuns(child, inherited + (style[node.tagName] ?? ""))).join("");
}

function paragraph(runs: string, properties = "") {
  return `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ""}${runs}</w:p>`;
}

function wordBlock(element: Element, depth = 0): string {
  const tag = element.tagName;
  if (tag === "TABLE") {
    const rows = (element as HTMLTableElement).rows;
    const columns = Math.max(1, ...Array.from(rows, (row) => row.cells.length));
    const grid = '<w:gridCol/>'.repeat(columns);
    return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${Array.from(rows, (row) =>
      `<w:tr>${Array.from(row.cells, (cell) => `<w:tc>${paragraph(wordRuns(cell, cell.tagName === "TH" ? "<w:b/>" : ""))}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
  }
  if (tag === "UL" || tag === "OL") {
    const start = Number(element.getAttribute("start") || 1);
    return Array.from(element.children, (item, index) => {
      const marker = tag === "OL" ? `${start + index}. ` : "• ";
      const indent = `<w:ind w:left="${360 * (depth + 1)}" w:hanging="240"/>`;
      const children = Array.from(item.childNodes);
      const inline = children.filter((child) => !(child instanceof Element && child.matches("ul,ol")));
      const runs = inline.map((child) => wordRuns(child)).join("");
      return paragraph(wordRun(marker) + runs, indent) + children
        .filter((child): child is Element => child instanceof Element && child.matches("ul,ol"))
        .map((child) => wordBlock(child, depth + 1)).join("");
    }).join("");
  }
  if (tag === "BLOCKQUOTE" || tag === "SECTION" || tag === "DIV") {
    if (element.children.length && Array.from(element.children).some((child) => child.matches("p,h1,h2,h3,h4,h5,h6,div,section,table,ul,ol,blockquote,pre"))) {
      return Array.from(element.children, (child) => wordBlock(child, depth)).join("");
    }
  }
  if (tag === "HR") return paragraph("", "<w:pBdr><w:bottom w:val=\"single\" w:sz=\"4\"/></w:pBdr>");
  return paragraph(wordRuns(element), /^H[1-6]$/.test(tag) ? `<w:pStyle w:val="Heading${tag[1]}"/>` : "");
}

async function wordDocument(sections: HTMLElement[], title: string) {
  const zip = new JSZip();
  const headingStyles = Array.from({ length: 6 }, (_, index) =>
    `<w:style w:type="paragraph" w:styleId="Heading${index + 1}"><w:name w:val="heading ${index + 1}"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="100"/><w:outlineLvl w:val="${index}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${36 - index * 2}"/></w:rPr></w:style>`).join("");
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
    .map((side) => `<w:${side} w:val="single" w:sz="4" w:color="BBBBBB"/>`).join("");
  zip.file("[Content_Types].xml", `<Types xmlns="${contentTypes}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`);
  zip.file("_rels/.rels", `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/_rels/document.xml.rels", `<Relationships xmlns="${relationships}"><Relationship Id="rId1" Type="${office}/styles" Target="styles.xml"/></Relationships>`);
  zip.file("word/styles.xml", `<w:styles xmlns:w="${word}">${headingStyles}<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders>${borders}</w:tblBorders></w:tblPr></w:style></w:styles>`);
  const body = sections.map((section) => Array.from(section.children, (child) => wordBlock(child)).join(""))
    .join(paragraph('<w:r><w:br w:type="page"/></w:r>'));
  const heading = sections[0]?.querySelector("h1") ? "" : paragraph(wordRun(title), '<w:pStyle w:val="Heading1"/>');
  zip.file("word/document.xml", `<w:document xmlns:w="${word}"><w:body>${heading}${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: "base64", compression: "DEFLATE" });
}

function htmlSection(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

async function powerPoint(options: Options, title: string) {
  const ppt = await import("@office-kit/pptx");
  const deck = ppt.createPresentation();
  if (options.marp) {
    const { captureMarpSlides } = await import("./marpPdf");
    const { width, height, slides } = await captureMarpSlides(options);
    const ratio = height / width;
    const w = ppt.inches(13.333 * Math.min(1, 1 / ratio));
    const h = ppt.emu(Math.round(w * ratio));
    ppt.setSlideSize(deck, { width: w, height: h });
    for (const item of slides) {
      options.signal.throwIfAborted();
      const slide = ppt.addBlankSlide(deck);
      const bytes = Uint8Array.from(atob(item.image.split(",")[1]), (char) => char.charCodeAt(0));
      ppt.addSlideImage(slide, bytes, { x: ppt.emu(0), y: ppt.emu(0), w, h, format: "png" });
      if (item.notes.length) ppt.setSlideNotes(slide, item.notes.join("\n\n"));
    }
  } else {
    const root = htmlSection(renderMarkdown(options.text));
    const blocks: { title: string; lines: string[] }[] = [{ title, lines: [] }];
    for (const [index, element] of Array.from(root.children).entries()) {
      if (/^H[1-6]$/.test(element.tagName)) {
        if (index === 0) blocks[0].title = element.textContent || title;
        else blocks.push({ title: element.textContent || title, lines: [] });
        continue;
      }
      for (const line of presentationLines(element)) {
        const words = line.match(/[^\s]{1,70}/gu) ?? [];
        let row = "";
        for (const word of words) {
          if (row && row.length + word.length + 1 > 70) {
            blocks.at(-1)!.lines.push(row);
            row = "";
          }
          row += row ? ` ${word}` : word;
        }
        blocks.at(-1)!.lines.push(row);
      }
    }
    const { inches } = ppt;
    for (const block of blocks) {
      for (let index = 0; index < Math.max(block.lines.length, 1); index += 11) {
        const slide = ppt.addBlankSlide(deck);
        const heading = ppt.addSlideTextBox(slide, { x: inches(.75), y: inches(.4), w: inches(11.8), h: inches(1.1), text: block.title });
        ppt.setShapeTextFormat(heading, { size: 28, bold: true });
        const body = ppt.addSlideTextBox(slide, { x: inches(.75), y: inches(1.65), w: inches(11.8), h: inches(5.4), text: block.lines.slice(index, index + 11).join("\n") });
        ppt.setShapeTextFormat(body, { size: 18 });
      }
    }
  }
  const bytes = await ppt.savePresentation(deck);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(binary);
}

function presentationLines(element: Element): string[] {
  if (element instanceof HTMLTableElement) {
    return Array.from(element.rows, (row) => Array.from(row.cells, (cell) => cell.textContent?.trim()).join(" | "));
  }
  if (element.matches("ul,ol")) {
    const start = Number(element.getAttribute("start") || 1);
    return Array.from(element.children, (item, index) =>
      `${element.tagName === "OL" ? `${start + index}.` : "•"} ${item.textContent?.trim() ?? ""}`);
  }
  return (element.textContent ?? "").trim().split("\n");
}

export async function exportOfficeNote(options: Options) {
  const name = options.notePath.split("/").at(-1)!;
  const title = name.replace(/\.(md|markdown)$/i, "");
  let data: string;
  if (options.format === "pptx") data = await powerPoint(options, title);
  else if (options.marp) {
    const { renderMarp } = await import("./marp");
    const { slides } = renderMarp(options.text);
    data = await wordDocument(slides.map((slide) => {
      const root = htmlSection(slide.html);
      return root.querySelector<HTMLElement>("section") ?? root;
    }), title);
  } else data = await wordDocument([htmlSection(renderMarkdown(options.text))], title);
  options.signal.throwIfAborted();
  const filename = pdfFilename(name, new Date()).replace(/\.pdf$/, `.${options.format}`);
  if (desktop) return invoke<string | null>("save_office_export", { filename, data, extension: options.format });
  const subtype = options.format === "docx" ? "wordprocessingml.document" : "presentationml.presentation";
  const link = document.createElement("a");
  link.href = `data:application/vnd.openxmlformats-officedocument.${subtype};base64,${data}`;
  link.download = filename;
  link.click();
  return filename;
}
