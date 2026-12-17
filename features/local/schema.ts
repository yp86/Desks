// Infer handler arguments from the same JSON Schema subset published by tools/list.
export interface Schema {
  type:string | readonly string[];
  enum?:readonly unknown[];
  items?:Schema;
  properties?:Readonly<Record<string,Schema>>;
  required?:readonly string[];
  additionalProperties?:false;
  description?:string;
  minimum?:number;
  maximum?:number;
}

type Primitive<T> = T extends 'string' ? string : T extends 'integer' ? number :
  T extends 'boolean' ? boolean : T extends 'null' ? null : never;
type Input<S extends Schema> =
  S extends {enum:readonly (infer T)[]} ? T :
  S extends {type:'array';items:infer I extends Schema} ? Input<I>[] :
  S extends {type:'object';properties:infer P extends Record<string,Schema>;required:readonly (infer K)[]}
    ? Arguments<P,K> :
  S['type'] extends readonly (infer T)[] ? Primitive<T> : Primitive<S['type']>;
export type Arguments<P extends Record<string,Schema>,K> =
  {[F in keyof P as F extends K ? F : never]:Input<P[F]>} &
  {[F in keyof P as F extends K ? never : F]?:Input<P[F]>};

export class ToolError extends Error {
  readonly value:{code:string;message:string};
  constructor(code:string,message:string,details:object={}){
    super(message);
    this.value={code,message,...details};
  }
}

export function validate<S extends Schema>(schema:S,value:unknown,path:string):asserts value is Input<S> {
  const kind=value===null?'null':Array.isArray(value)?'array':typeof value;
  const valid=[schema.type].flat().some(type=>type===kind || type==='integer'&&Number.isSafeInteger(value));
  if(!valid || schema.enum&&!schema.enum.includes(value)) throw new ToolError('invalid_input',path+' 값을 확인해 주세요.');
  if(kind==='object' && value && typeof value==='object'){
    for(const key of schema.required||[]) if(!Object.hasOwn(value,key))
      throw new ToolError('invalid_input',path+'.'+key+'가 필요합니다.');
    for(const [key,item] of Object.entries(value as Record<string,unknown>)){
      if(!Object.hasOwn(schema.properties!,key)) throw new ToolError('invalid_input',path+'.'+key+'는 사용할 수 없습니다.');
      validate(schema.properties![key],item,path+'.'+key);
    }
  }
  if(Array.isArray(value)) value.forEach((item:unknown,index)=>validate(schema.items!,item,path+'['+index+']'));
}
