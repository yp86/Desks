// The pinned browser distribution is synchronous. Only the five custom renderers are used.
declare module '*vendor/marked.js' {
  interface Token {type:string}
  interface Renderer<Options> {
    parser:{options:Options;parseInline(tokens:Token[]):string};
    html(token:{text:string}):string;
    text(token:{text:string;tokens?:Token[]}):string;
    codespan(token:{text:string}):string;
    image(token:{href:string;text:string}):string;
    link(token:{href:string;tokens:Token[]}):string;
  }
  export class Marked<Options> {
    constructor(config:{breaks:boolean;renderer:Omit<Renderer<Options>,'parser'> & ThisType<Renderer<Options>>});
    parse(text:string,options:Options):string;
  }
}
