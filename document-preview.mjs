import { Marked } from './public/vendor/marked.js';
import { escape, projectTarget } from './public/response.js';
import {translate} from './public/i18n.js';

export function decodeEntities(text) {
  const named = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ' };
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (entity, name) => {
    name = name.toLowerCase();
    if (name in named) return named[name];
    const value = name.startsWith('#x') ? parseInt(name.slice(2),16) : Number(name.slice(1));
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : entity;
  });
}

function documentTarget(href, options) {
  try {
    href = decodeEntities(href);
    if (href.startsWith('#')) return {url:href};
    if (/^https?:\/\//i.test(href)) return {url:new URL(href).href, external:true};
    return projectTarget(href, options);
  } catch {
    return null;
  }
}

function documentImage(source, description, attributes, options) {
  const target = documentTarget(source, options);
  const alt = escape(description);
  const label = alt || translate(options.language,'이미지 열기');
  if (!target) return alt;
  const href = escape(target.url);
  if (!target.image) {
    if (options.insideLink) return alt;
    return '<a href="' + href + '">' + label + '</a>';
  }
  let dimensions = '';
  for (const name of ['width','height']) {
    if (/^[1-9]\d{0,4}$/.test(attributes[name])) dimensions += ' ' + name + '="' + attributes[name] + '"';
  }
  const image = '<img src="' + href + '&amp;preview=1" alt="' + label + '"' + dimensions + ' loading="lazy" decoding="async">';
  return options.insideLink ? image : '<a class="document-image" href="' + href + '">' + image + '</a>';
}

// Marked can put several tags and the intervening text in one HTML token.
// Emit only new elements and attributes from this small document vocabulary.
function documentHtml(text, options) {
  const tags = /<(\/?)(div|p|h[1-6]|img|br|details|summary)(?=[\s/>])((?:[^<>"']|"[^"<]*"|'[^'<]*')*)>/gi;
  let result = '', end = 0;
  for (const match of text.matchAll(tags)) {
    result += escape(text.slice(end,match.index));
    end = match.index + match[0].length;
    const tag = match[2].toLowerCase();
    if (match[1]) {
      if (tag !== 'img' && tag !== 'br') result += '</' + tag + '>';
      continue;
    }
    const attrs = Object.create(null);
    const attr = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
    for (const [,key,quoted,single,bare] of match[3].matchAll(attr)) {
      attrs[key.toLowerCase()] = quoted ?? single ?? bare ?? '';
    }
    if (tag === 'img') {
      result += documentImage(attrs.src || '', decodeEntities(attrs.alt || ''), attrs, options);
    } else {
      const align = (attrs.align || '').toLowerCase();
      const alignment = ['div','p'].includes(tag) && ['left','center','right'].includes(align) ? ' align="' + align + '"' : '';
      result += '<' + tag + alignment + (tag === 'details' && 'open' in attrs ? ' open' : '') + '>';
    }
  }
  return result + escape(text.slice(end));
}

const markdown = new Marked({ gfm:true, renderer:{
  html({text}) { return documentHtml(text, this.parser.options); },
  text(token) {
    return token.tokens ? this.parser.parseInline(token.tokens) : escape(decodeEntities(token.text));
  },
  heading({tokens,depth}) {
    const label = this.parser.parseInline(tokens,this.parser.textRenderer);
    const base = decodeEntities(label.replace(/<[^>]*>/g,'')).toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\s-]/gu,'').trim().replace(/\s/g,'-') || 'section';
    const seen = this.parser.options.headingIds;
    let id = base, index = seen.get(base) || 0;
    while (seen.has(id)) id = base + '-' + (++index);
    seen.set(base,index);
    seen.set(id,0);
    return '<h' + depth + ' id="' + escape(id) + '">' + this.parser.parseInline(tokens) + '</h' + depth + '>\n';
  },
  image({href,text}) { return documentImage(href,decodeEntities(text),{},this.parser.options); },
  link({href,tokens}) {
    const options = this.parser.options;
    const previous = options.insideLink;
    options.insideLink = true;
    let label;
    try { label = this.parser.parseInline(tokens); } finally { options.insideLink = previous; }
    const target = documentTarget(href,options);
    if (!target || previous) return label;
    const external = target.external ? ' target="_blank" rel="noopener noreferrer"' : '';
    return '<a href="' + escape(target.url) + '"' + external + '>' + label + '</a>';
  }
}});

export function renderDocument(text, projectId, directory,language='ko',root,deskId) {
  try {
    return markdown.parse(text, {projectId,directory,language,root,deskId,headingIds:new Map()});
  } catch {
    return '<pre>' + escape(text) + '</pre>';
  }
}
