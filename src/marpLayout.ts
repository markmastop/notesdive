import type Token from "markdown-it/lib/token.mjs";
import type { Plugin } from "postcss";

const slide = "div.marpit > div[data-marp-slide]";
const layer = `${slide} > div[data-marp-layer]`;

// Map only Marpit's slide wrappers to HTML. This keeps the generated layout and
// theme rules while avoiding WebKit foreignObject paint/hit testing and keeping
// the slide content available to the PDF canvas renderer.
export function useNativeMarpLayers(tokens: Token[]) {
  for (const token of tokens) {
    switch (token.type) {
      case "marpit_inline_svg_open":
        token.attrs = [["data-marp-slide", ""]];
        token.tag = "div";
        break;
      case "marpit_inline_svg_content_open":
      case "marpit_advanced_background_foreign_object_open": {
        const width = String(token.attrGet("width"));
        const x = token.attrGet("x");
        const background = token.attrGet("data-marpit-advanced-background");
        token.attrs = [["data-marp-layer", ""]];
        if (background) token.attrSet("data-marpit-advanced-background", background);
        if (width.endsWith("%")) token.attrSet("style", `width:${width};left:${x || "0"}`);
        token.tag = "div";
        break;
      }
      case "marpit_inline_svg_close":
      case "marpit_inline_svg_content_close":
      case "marpit_advanced_background_foreign_object_close":
        token.tag = "div";
        break;
    }
  }
}

export const marpLayerCss = Object.assign((): Plugin => ({
  postcssPlugin: "notesdive-marp-layers",
  Once(root) {
    root.walkRules((rule) => {
      if (!rule.selector.includes("div.marpit > svg")) return;
      rule.selectors = rule.selectors.map((selector) => selector
        .replace(/^div\.marpit > svg(?:\[data-marpit-svg\])? > foreignObject(?=\s|\[|$)/, layer)
        .replace(/^div\.marpit > svg\[data-marpit-svg\]/, slide));
    });
    root.append(`
      ${slide} { position: relative; width: 100%; height: 100%; overflow: hidden; }
      ${layer} { position: absolute; top: 0; left: 0; width: 100%; height: 100%; overflow: hidden; z-index: 0; }
    `);
  },
}), { postcss: true });
