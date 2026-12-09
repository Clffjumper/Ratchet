export const maintenanceCategories=['Electrical','Plumbing','Carpentry','Civil Maintenance','Other'];
// Maintenance groups related trades: structural work is civil maintenance; IT, networking and other electrical work go to the electricians.
const maintenanceGroups:Record<string,string>={'Civil / Structural':'Civil Maintenance','IT / Networking':'Electrical'};
export function maintenanceCategory(category:string){const grouped=maintenanceGroups[category]||category;return maintenanceCategories.includes(grouped)?grouped:'Other';}
export function matchesComplaint(c:any,f:{search:string;status:string;category:string;severity:string;location:string;technician:string;from:string;to:string},maintenance:boolean){
 const submitted=new Date(c.created_at);const day=`${submitted.getFullYear()}-${String(submitted.getMonth()+1).padStart(2,'0')}-${String(submitted.getDate()).padStart(2,'0')}`;
 return (!f.search||`${c.title} CMP-${String(c.number).padStart(4,'0')} ${c.description}`.toLowerCase().includes(f.search.toLowerCase()))&&(!f.status||c.status===f.status)&&(!f.category||(maintenance?maintenanceCategory(c.category):c.category)===f.category)&&(!f.severity||(c.final_severity||c.ai_result?.severity)===f.severity)&&(!f.location||c.building===f.location)&&(!f.technician||c.technician_ids.includes(f.technician))&&(!f.from||day>=f.from)&&(!f.to||day<=f.to);
}
