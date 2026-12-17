import type {Fields} from './views.js';

export class DialogFields extends FormData implements Fields {
  override get(name:string) {
    const value=super.get(name);
    return typeof value==='string' ? value : null;
  }
  override getAll(name:'evidence'):File[];
  override getAll(name:string):string[];
  override getAll(name:string) {
    const values=super.getAll(name);
    return name==='evidence'?values.filter(v=>v instanceof File):values.filter(v=>typeof v==='string');
  }
}
