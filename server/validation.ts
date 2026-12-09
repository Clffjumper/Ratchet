import {z} from 'zod';
export const categories=['Electrical','Plumbing','Carpentry','Civil Maintenance','Civil / Structural','Furniture','IT / Networking','Cleaning / Sanitation','Mechanical','Other'] as const;
/**
 * A language model sometimes answers with a category that is not on the list ("Furniture repair", "electrical", "Appliance").
 * Instead of rejecting the whole answer, an exact match (any case) is used, otherwise the closest category by keyword, otherwise "Other".
 */
const categoryWords:[typeof categories[number],RegExp][]=[
 ['Electrical',/electr|wiring|wire|socket|switch|light|lamp|bulb|tube|fan|spark|power|current|fuse|circuit|projector|appliance/i],
 ['Plumbing',/plumb|tap|pipe|leak|water|drain|tank|flush|sink|toilet/i],
 ['IT / Networking',/network|wifi|wi-fi|internet|computer|pc|server|router|printer|it/i],
 ['Cleaning / Sanitation',/clean|sanit|garbage|waste|dust|hygiene|washroom|dirty/i],
 ['Furniture',/furnit|bench|desk|chair|table|cupboard|locker|shelf/i],
 ['Carpentry',/carpent|wood|door|window|hinge|lock|latch|frame/i],
 ['Civil / Structural',/structur|crack|beam|column|slab|ceiling|roof|foundation/i],
 ['Civil Maintenance',/civil|wall|floor|paint|plaster|tile|concrete|masonry|pavement/i],
 ['Mechanical',/mechan|lift|elevator|generator|pump|motor|compressor|gate|machine/i],
];
export function normalizeCategory(value:unknown):unknown{
 if(typeof value!=='string')return value;
 const text=value.trim();const exact=categories.find(c=>c.toLowerCase()===text.toLowerCase());if(exact)return exact;
 return categoryWords.find(([,re])=>re.test(text))?.[0]||'Other';
}
/** For answers from a language model: tolerant of a category that is not on the list. */
export const modelCategory=z.preprocess(normalizeCategory,z.enum(categories));
/** Severity has two levels. People (HoD, Maintenance Head) can only choose one of these. */
export const severity=z.enum(['Minor','Major']);
/** For answers from an AI model or the ML service: an old-style "Medium" counts as Major. */
export const severityFromModel=z.preprocess(v=>v==='Medium'?'Major':v,severity);
/** The same rule for stored or historical values read back from the database. */
export const twoLevel=(s:string|null|undefined)=>s==='Medium'?'Major':s??null;
export const annotationSchema=z.object({id:z.string().max(100),kind:z.enum(['pointer','arrow','circle']),x:z.number().min(0).max(1),y:z.number().min(0).max(1),x2:z.number().min(0).max(1).optional(),y2:z.number().min(0).max(1).optional(),note:z.string().max(300)});
export const aiSchema=z.object({category:modelCategory,severity:severityFromModel,identifiedObject:z.string().max(500),reportedIssue:z.string().max(2000),visualEvidence:z.string().max(2000),inferences:z.string().max(2000),recommendedDepartment:z.string().max(200),summary:z.string().max(2000),uncertainty:z.string().max(2000),confidence:z.number().min(0).max(1),needsMoreInformation:z.boolean(),questions:z.array(z.string().max(500)).max(10),safetyWarning:z.boolean()});
export const short=z.string().trim().min(1).max(200);
export const bodyText=z.string().trim().min(1).max(10000);
