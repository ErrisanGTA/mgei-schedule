import fs from 'node:fs/promises'
import {setTimeout as pause} from 'node:timers/promises'

const url='http://rsp.iseu.by/Raspisanie/TimeTable/umuteachers.aspx'
const root='public/preview/teachers/'
const clean=s=>s.replace(/<[^>]*>/g,' ').replace(/&nbsp;/gi,' ').replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim()
async function get(body){
 for(let attempt=0;;attempt++){
  try{
   const r=await fetch(url,{method:body?'POST':'GET',body,signal:AbortSignal.timeout(9000)})
   if(!r.ok)throw Error(String(r.status))
   return await r.text()
  }catch(e){if(body||attempt>=1)throw e;await pause(1600)}
 }
}
function parse(s){
 const table=s.match(/<table[^>]*id="TT"[^>]*>([\s\S]*?)<\/table>/i)
 if(!table){
  const msg=clean(s.match(/id="lMessage"[^>]*>([\s\S]*?)<\/span>/i)?.[1]||'')
  if(!msg)throw Error('Missing table')
  return {days:{},message:msg}
 }
 const days={}
 let day='',time=''
 for(const [,row] of table[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)){
  if(row.includes('cell-header'))continue
  const cells=[...row.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/gi)]
  const field=k=>clean(cells.find(c=>c[1].includes('cell-'+k))?.[2]||'')
  const d=field('date').match(/Понедельник|Вторник|Среда|Четверг|Пятница|Суббота|Воскресенье/i)?.[0]
  if(d){day=d[0].toUpperCase()+d.slice(1).toLowerCase();time=''}
  const subject=field('discipline')
  if(!subject)continue
  time=clean(row).match(/\d{1,2}:\d\d\s*[-–—]\s*\d{1,2}:\d\d/)?.[0].replace(/\s/g,'')||time
  if(!time||!day)throw Error('Invalid timetable row')
  const topic=field('staff')
  ;(days[day]??=[]).push({time,subject,groups:field('subgroup'),room:field('auditory'),topics:topic?[topic]:[]})
 }
 return {days}
}
const page=await get().catch(()=> '')
function options(id){
 const block=page.split('id="'+id+'"')[1]?.split('</select>')[0]||''
 return [...block.matchAll(/<option[^>]*value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/gi)].map(m=>({value:m[1],text:clean(m[2])}))
}
const allGroups=options('DropDownList1').filter(t=>/^-?\d+$/.test(t.value)&&t.value!=='0').map(t=>({groupId:t.value,groupName:t.text}))
const dayMs=86400000,today=Math.floor((Date.now()+10800000)/dayMs)*dayMs
const monday=today-((new Date(today).getUTCDay()+6)%7)*dayMs
const meta=JSON.parse(await fs.readFile('public/data/meta.json','utf8'))
const targetWeeks=meta.targetWeeks.filter(w=>{
 const [d,m,y]=w.text.split('.').map(Number)
 const diff=Date.UTC(y,m-1,d)-monday
 return diff===0||diff===7*dayMs
})
if(!targetWeeks.length)throw Error('Missing week')
const base=new URLSearchParams()
for(const [tag] of page.matchAll(/<input[^>]*type="hidden"[^>]*>/gi)){
 const name=tag.match(/name="([^"]+)"/)?.[1]
 if(name)base.set(name,tag.match(/value="([^"]*)"/)?.[1]||'')
}
base.set('Show','Показать')
await fs.mkdir(root+'weeks',{recursive:true})

const norm=s=>s.toLowerCase().replace(/ё/g,'е').replace(/[^а-яa-z]+/gi,' ').trim()
const official=[...allGroups]
const byName=new Map(allGroups.map(t=>[norm(t.groupName),t]))
const results=new Map()
for(const w of targetWeeks){
 const result={}
 results.set(w.text,result)
 for(const g of meta.allGroups){
  const file='public/data/parsed/'+g.groupId+'_'+w.text+'.json'
  const source=await fs.readFile(file,'utf8').then(JSON.parse).catch(()=>null)
  for(const [day,rows] of Object.entries(source?.days||{})){
   for(const c of rows){
    if(!c.teacher)continue
    let name=' '+norm(c.teacher)
    let matches=official.filter(t=>name.includes(' '+norm(t.groupName)))
    if(!matches.length){
     const n=c.teacher.match(/[А-ЯЁ][а-яё-]+\s+[А-ЯЁ][а-яё-]+\s+[А-ЯЁ][а-яё-]+/u)?.[0]
     if(!n)continue
     if(!byName.has(norm(n))){
      const teacher={groupName:n,groupId:'local-'+norm(n)}
      allGroups.push(teacher)
      byName.set(norm(n),teacher)
     }
     matches=[byName.get(norm(n))]
    }
    for(const t of matches){
     const entry=result[t.groupId]??={days:{},fallback:true}
     const items=entry.days[day]??=[]
     const same=items.find(a=>a.time===c.time&&a.subject===c.subject&&a.room===c.room)
     const label=[g.groupName,c.subgroup].filter(Boolean).join(' · ')
     if(same)same.groups+=', '+label
     else items.push({time:c.time,subject:c.subject,groups:label,room:c.room||'',topics:c.topics||[]})
    }
   }
  }
 }
 for(const entry of Object.values(result))for(const rows of Object.values(entry.days))rows.sort((a,b)=>a.time.padStart(11,'0').localeCompare(b.time.padStart(11,'0')))
 console.log('Group index',w.text,Object.keys(result).length)
}
if(!allGroups.length)throw Error('No teacher data')
const deadline=Date.now()+(process.env.GITHUB_EVENT_NAME==='push'?95000:480000)
let errors=0,received=0
const queue=official.flatMap(t=>targetWeeks.map(w=>[t.groupId,w]))
async function worker(){
 while(queue.length&&Date.now()<deadline&&errors<5){
  const [id,w]=queue.shift()
  const body=new URLSearchParams(base)
  body.set('DropDownList1',id)
  body.set('ddlWeek',w.value)
  try{
   const data=parse(await get(body))
   const result=results.get(w.text)
   if(Object.keys(data.days).length||!result[id])result[id]=data
   errors=0
   received++
  }catch{errors++}
  await pause(250)
 }
}
await Promise.all([worker(),worker()])
console.log('Teacher responses',received)
allGroups.sort((a,b)=>a.groupName.localeCompare(b.groupName,'ru'))
for(const [key,result] of results){
 for(const t of allGroups)result[t.groupId]??={days:{},fallback:true,message:'Нет подтверждённых данных. Проверьте расписание на сайте МГЭИ.'}
 await fs.writeFile(root+'weeks/'+key+'.json',JSON.stringify(result))
}
const updatedAtFormatted=new Date().toLocaleString('ru-RU',{timeZone:'Europe/Minsk',dateStyle:'short',timeStyle:'short'})
await fs.writeFile(root+'meta.json',JSON.stringify({updatedAtFormatted,allGroups,targetWeeks}))
