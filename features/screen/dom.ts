import type {Selector} from '../protocol/views.js';

// IDs in the permanent shell have a known element type. Queries on views
// created at runtime are nullable and narrowed at the event boundary.
export const $:Selector=(selector:string)=>document.querySelector(selector);
export function activeElement() {
  const el=document.activeElement;
  return el instanceof HTMLElement ? el : null;
}
