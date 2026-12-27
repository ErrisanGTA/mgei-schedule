import fs from 'node:fs/promises'
import {setTimeout as pause} from 'node:timers/promises'

const url='http://rsp.iseu.by/Raspisanie/TimeTable/umuteachers.aspx'
const root='public/preview/teachers/'
const clean=s=>s.replace(/<[^>]*>/g,' ').replace(/&nbsp;/gi,' ').replace(/&quot;/g,'"').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim()
async function get(body){
 for(let attempt=0;;attempt++){
  try{
   const r=await fetch(url,{method:body?'POST':'GET',body,signal:AbortSignal.timeout(18000)})
   if(!r.ok)throw Error(String(r.status))
   return await r.text()
  }catch(e){if(attempt>=1)throw e;await pause(1600)}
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
const page=await get()
function options(id){
 const block=page.split('id="'+id+'"')[1]?.split('</select>')[0]||''
 return [...block.matchAll(/<option[^>]*value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/gi)].map(m=>({value:m[1],text:clean(m[2])}))
}
const allGroups=options('DropDownList1').filter(t=>/^-?\d+$/.test(t.value)&&t.value!=='0').map(t=>({groupId:t.value,groupName:t.text}))
const dayMs=86400000,today=Math.floor((Date.now()+10800000)/dayMs)*dayMs
const monday=today-((new Date(today).getUTCDay()+6)%7)*dayMs
const targetWeeks=options('ddlWeek').filter(w=>{
 const [d,m,y]=w.text.split('.').map(Number)
 const diff=Date.UTC(y,m-1,d)-monday
 return diff===0||diff===7*dayMs
})
if(!allGroups.length||!targetWeeks.length)throw Error('Teacher form unavailable')
const base=new URLSearchParams()
for(const [tag] of page.matchAll(/<input[^>]*type="hidden"[^>]*>/gi)){
 const name=tag.match(/name="([^"]+)"/)?.[1]
 if(name)base.set(name,tag.match(/value="([^"]*)"/)?.[1]||'')
}
base.set('Show','Показать')
await fs.mkdir(root+'weeks',{recursive:true})
let lessons=0
for(const week of targetWeeks){
 const queue=[...allGroups],result={}
 async function worker(){
  while(queue.length){
   const {groupId}=queue.shift()
   const body=new URLSearchParams(base)
   body.set('DropDownList1',groupId)
   body.set('ddlWeek',week.value)
   try{
    const data=parse(await get(body))
    result[groupId]=data
    lessons+=Object.values(data.days).flat().length
   }catch(e){console.warn('Missing',groupId,week.text,e.message)}
   await pause(180)
  }
 }
 await Promise.all([worker(),worker()])
 console.log('Teacher week',week.text,Object.keys(result).length,'of',allGroups.length,'cumulative lessons',lessons)
 if(Object.keys(result).length<allGroups.length*.9)throw Error('Incomplete teacher week')
 await fs.writeFile(root+'weeks/'+week.text+'.json',JSON.stringify(result))
}
const updatedAtFormatted=new Date().toLocaleString('ru-RU',{timeZone:'Europe/Minsk',dateStyle:'short',timeStyle:'short'})
await fs.writeFile(root+'meta.json',JSON.stringify({updatedAtFormatted,allGroups,targetWeeks}))
