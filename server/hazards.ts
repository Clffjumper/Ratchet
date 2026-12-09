import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

/**
 * Safety-hazard rules, shared with the ML analyser. The list lives in ml/hazards.json and the Python service (ml/nlp_engine.py) reads the
 * same file, so the "Scan with ML" button and the AI button agree on what counts as a hazard (sparks, exposed wires, burning smell, collapse...).
 * A rule matches lower-case text; a match is ignored when a negation word ("no", "not", "without"...) comes just before it, so "no sparks" is not a hazard.
 */
type Rules={negation:string;hazards:{label:string;pattern:string}[]};
type Compiled={negation:RegExp;hazards:{label:string;re:RegExp}[]};
let compiled:Compiled|null|undefined;
function load():Compiled|null{
 if(compiled!==undefined)return compiled;
 try{
  const raw:Rules=JSON.parse(readFileSync(fileURLToPath(new URL('../ml/hazards.json',import.meta.url)),'utf8'));
  compiled={negation:new RegExp(raw.negation),hazards:raw.hazards.map(h=>({label:h.label,re:new RegExp(h.pattern,'g')}))};
 }catch(error:any){
  console.warn("Safety hazard rules (ml/hazards.json) could not be loaded, so the AI analyser relies on the model's own judgement only:",error.message);
  compiled=null;
 }
 return compiled;
}
/** The labels of the hazards described in `text` (for example ["sparking","burning smell"]); empty when there are none. */
export function hazardsIn(text:string):string[]{
 const rules=load();if(!rules)return [];
 const t=text.toLowerCase();const found:string[]=[];
 for(const {label,re} of rules.hazards){
  re.lastIndex=0;let m:RegExpExecArray|null;
  while((m=re.exec(t))){
   if(!rules.negation.test(t.slice(Math.max(0,m.index-24),m.index))){found.push(label);break;}
   if(m[0].length===0)re.lastIndex++;
  }
 }
 return found;
}
/** Short reason shown to the user, e.g. "it mentions sparking, burning smell". */
export const hazardReason=(found:string[])=>'it mentions '+found.slice(0,3).join(', ');
/**
 * A fan (ceiling, table, wall or pedestal) is an electrical fault for the maintenance team. Small vision models often file it as
 * Mechanical, Carpentry or Furniture, so when the words or the photo description mention a fan the category is corrected to Electrical.
 * Exhaust fans and extractors are left to the model (they are plant equipment).
 */
export function fanCategory<T extends string>(category:T,text:string):T|'Electrical'{
 if(!['Mechanical','Carpentry','Furniture','Other'].includes(category))return category;
 return /\bfans?\b/i.test(text)&&!/\b(exhaust|extractor)\b/i.test(text)?'Electrical':category;
}
