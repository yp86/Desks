import errors from './server-en.js';
import {formatMessage} from '../public/languages.js';
import notebook from './notebook-system-en.js';
import {translateMergeSystem} from '../public/locales/merge-system-en.js';

const catalogs = {en:{...errors,...notebook}};

export function serverText(language, source, params) {
  const catalog=catalogs[language];
  if(catalog && !Object.hasOwn(catalog,source)){
    const translated=translateMergeSystem(language,source);
    if(translated!==source)return translated;
  }
  return formatMessage(catalog,source,params);
}
