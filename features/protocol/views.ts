import type {Post} from './api.js';
import type {Task,Project,Names,Provider,Run,Entry,Question,ModelKind,Seat} from './notebook.js';
import type {State} from './state.js';

// Static controls in public/index.html. Dynamic panels narrow the element
// type locally when they create and query their own markup.
export type Controls =
  & Record<'#toggleNav' | '#addProject' | '#extensionsButton' | '#reprobe', HTMLElementTagNameMap['button']>
  & Record<'#notifications' | '#modelButton' | '#collaborationMode' | '#addTaskFlow', HTMLElementTagNameMap['button']>
  & Record<'#designMode' | '#blindChoiceMode' | '#planMode' | '#buildMode', HTMLElementTagNameMap['button']>
  & Record<'#independentReviewMode' | '#consensusReviewMode' | '#clearCollaborationMode' | '#consensusTurns', HTMLElementTagNameMap['button']>
  & Record<'#resumeTaskFlow' | '#finishTaskFlowStep' | '#halt' | '#nextRun', HTMLElementTagNameMap['button']>
  & Record<'#replaceRun' | '#send' | '#editReviewSelection' | '#clearBuildReference', HTMLElementTagNameMap['button']>
  & Record<'#closeDialog' | '#recordBack' | '#dismiss' | '#exportCopy', HTMLElementTagNameMap['button']>
  & Record<'#confirm' | '#extensionsClose' | '#extensionTab' | '#globalTab', HTMLElementTagNameMap['button']>
  & Record<'#shortcutTab' | '#checkExtensions' | '#closeMarkdownPreview', HTMLElementTagNameMap['button']>
  & Record<'#summaryModels', HTMLElementTagNameMap['datalist']>
  & Record<'#runUsage' | '#extensionAdd', HTMLElementTagNameMap['details']>
  & Record<'#modal' | '#extensions' | '#markdownPreview', HTMLElementTagNameMap['dialog']>
  & Record<'#providers' | '#deskContent' | '#decisionPrompt' | '#chips', HTMLElementTagNameMap['div']>
  & Record<'#skillStatus' | '#skillOptions' | '#consensusChoices' | '#taskFlowChoices', HTMLElementTagNameMap['div']>
  & Record<'#reviewSelection' | '#dialogContent' | '#shortcutPanel' | '#shortcutTable', HTMLElementTagNameMap['div']>
  & Record<'#globalPanel' | '#extensionPanel' | '#extensionActivity' | '#extensionFeedback', HTMLElementTagNameMap['div']>
  & Record<'#installedExtensions' | '#notice' | '#consensusLive', HTMLElementTagNameMap['div']>
  & Record<'#composer' | '#dialogForm' | '#fileOpenerForm' | '#globalForm', HTMLElementTagNameMap['form']>
  & Record<'#extensionForm', HTMLElementTagNameMap['form']>
  & Record<'#modalTitle' | '#extensionsTitle' | '#markdownPreviewTitle', HTMLElementTagNameMap['h2']>
  & Record<'#inventoryHeading', HTMLElementTagNameMap['h3']>
  & Record<'#files' | '#buildPlanOnly' | '#workPatternApply' | '#fileOpenerExtension', HTMLElementTagNameMap['input']>
  & Record<'#summaryModel' | '#missingExtensions', HTMLElementTagNameMap['input']>
  & Record<'#buildPlanChoice' | '#workPatternChoice' | '#discoveryField', HTMLElementTagNameMap['label']>
  & Record<'#workspace', HTMLElementTagNameMap['main']>
  & Record<'#navigation', HTMLElementTagNameMap['nav']>
  & Record<'#offline' | '#taskFlowGroup' | '#directionModeGroup' | '#designBuildModeGroup', HTMLElementTagNameMap['p']>
  & Record<'#reviewModeGroup' | '#taskFlowStatus' | '#dialogError' | '#shortcutError', HTMLElementTagNameMap['p']>
  & Record<'#shortcutEmpty' | '#conversationProviderFeedback' | '#markdownFeedback' | '#globalFeedback', HTMLElementTagNameMap['p']>
  & Record<'#activityPane', HTMLElementTagNameMap['section']>
  & Record<'#displayLanguage' | '#newConversationProvider' | '#markdownOpener' | '#fileOpenerApp', HTMLElementTagNameMap['select']>
  & Record<'#summaryEffort' | '#extensionScope' | '#discoveredExtensions', HTMLElementTagNameMap['select']>
  & Record<'#jointChoiceHint' | '#blindChoiceHint' | '#planChoiceHint' | '#buildChoiceHint', HTMLElementTagNameMap['small']>
  & Record<'#independentReviewHint' | '#consensusReviewHint' | '#reviewSelectionSummary' | '#workPatternHint', HTMLElementTagNameMap['small']>
  & Record<'#buildHint', HTMLElementTagNameMap['small']>
  & Record<'#collaborationLabel' | '#modeDetail' | '#displayLanguageLabel' | '#newConversationProviderLabel', HTMLElementTagNameMap['span']>
  & Record<'#activityTitle' | '#jointChoiceLabel' | '#blindChoiceLabel' | '#planChoiceLabel', HTMLElementTagNameMap['strong']>
  & Record<'#buildChoiceLabel' | '#independentReviewLabel' | '#consensusReviewLabel', HTMLElementTagNameMap['strong']>
  & Record<'#shortcutList', HTMLElementTagNameMap['tbody']>
  & Record<'#message', HTMLElementTagNameMap['textarea']>
  & Record<'#fileOpenerRules' | '#extensionList', HTMLElementTagNameMap['ul']>;
export interface Selector {
  <Key extends keyof Controls>(selector:Key):Controls[Key];
  <ElementType extends HTMLElement = HTMLElement>(selector:string):ElementType | null;
}
export interface ShortcutBinding {command:string;scope:string;scopeLabel?:string;keys:string;desktop?:boolean}
export interface Shortcut extends ShortcutBinding {label:string;ariaKeys:string}

export interface PageState {
  readonly tab:string;
  readonly dragging:boolean;
  readonly state:State;
  readonly deskId:string;
  readonly names:Names;
  readonly tasksById:Map<string,Task>;
  readonly signature:string;
}
export interface Fields extends FormData {
  get(name:string):string | null;
  getAll(name:'evidence'):File[];
  getAll(name:string):string[];
  has(name:string):boolean;
}
export type FormAction = (form:Fields,submitter?:string)=>unknown;
export type Modal = (title:string,content:string,label?:string|null,action?:FormAction|null,dismissLabel?:string,shortcutScope?:string)=>void;
export type DeskRows = {entries:Entry;questions:Question;runs:Run;seats:Seat};
export interface View {
  pageState:PageState;
  $:Selector;
  familiarNames:Names;
  modelKinds:Record<ModelKind,string>;
  seatWorkKinds:ModelKind[];
  icon(name?:string):string;
  button(action:string,label:string,cls?:string,id?:string,glyph?:string):string;
  badge(label:string,cls?:string):string;
  stamp(value?:string | null):string;
  time(value?:string | null):string;
  toast(message:string):void;
  field(label:string,html:string):string;
  input(name:string,value?:string,attrs?:string):string;
  area(name:string,value?:string,attrs?:string):string;
  options(items:readonly (readonly string[])[],selection?:string | null):string;
  modal:Modal;
  confirmAction(title:string,message:string,label:string,fn:FormAction):void;
  currentTask():Task | undefined;
  project():Project | undefined;
  available(provider?:Provider | null):boolean;
  readyProvider(provider?:Provider | null):Provider;
  all<Key extends keyof DeskRows>(key:Key,id?:string):DeskRows[Key][];
  last(key:'runs',id?:string):Run | undefined;
  active(run?:Run):boolean;
  updateComposer(task?:Task):void;
  post:Post;
  refresh(force?:boolean):Promise<void>;
}
