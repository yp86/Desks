// These animation previews also open directly from the repository in Korean.
let motionText: (source:string, params?:Record<string, unknown>)=>string = source => source;
const motionLanguageReady = document.documentElement.lang==='ko' ? Promise.resolve() :
  import('../language/i18n.js').then(({t,translateStatic})=>{
    motionText=t;
    translateStatic();
  });
