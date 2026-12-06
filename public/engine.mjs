import {evaluate,validateBatch,seedDemo,fail,today,clean} from './core.mjs';
const id=()=>globalThis.crypto.randomUUID?.()||'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,c=>{const v=globalThis.crypto.getRandomValues(new Uint8Array(1))[0]&15;return (c==='x'?v:(v&3|8)).toString(16)});
export function newState(demo=false){return {stock:demo?seedDemo():[],sessions:{},audit:[],serials:{}}}
const log=(s,event,extra={})=>{s.audit.push({id:id(),at:new Date().toISOString(),event,...extra});};
const fingerprint=b=>JSON.stringify([b.id,b.productId,b.name,b.nameAr,b.strength,b.form,b.gtin,b.lot,b.expiry,b.code,b.location,b.shelf,b.lasa,b.highAlert,b.approved,b.status]);
function view(v){return {batch:v.batch,earlier:v.earlier,required:v.required}}
function safeSession(s,p,actor){const x=s.sessions[clean(p.session)];if(!x||x.actor!==actor.id||x.location!==actor.location)fail('SESSION','انتهت جلسة التحقق. امسح الدواء مجدداً.');if(!x.completed&&Date.now()>x.until)fail('SESSION','انتهت جلسة التحقق. امسح الدواء مجدداً.');return x}
function recheck(s,x){let v=evaluate(s.stock,x.raw,x.location);if(fingerprint(v.batch)!==x.fingerprint)fail('CHANGED','تغيرت بيانات الدواء. امسحه مجدداً.');if(v.earlier)fail('FEFO','توجد تشغيلة أقرب انتهاءً. امسحها أولاً.');if(v.serial&&s.serials[v.batch.gtin+'|'+v.serial])fail('DUPLICATE','سبق تسجيل صرف هذه العبوة المتسلسلة.');return v}
export function processRequest(s,action,p,actor){const admin=actor.role==='admin';if(action==='status')return {mode:actor.demo?'demo':'live',authorized:true,location:actor.location};if(action==='list'){if(!admin)fail('AUTH','هذه الصفحة مخصصة للإدارة.');return {stock:s.stock,audit:s.audit.slice(-100).reverse()}}
 if(action==='save'){
  if(!admin)fail('AUTH','غير مصرح.');let x=validateBatch(p,actor.demo);let old=p.id?s.stock.find(b=>b.id===p.id):null;if(p.id&&!old)fail('UNKNOWN','التشغيلة غير موجودة.');if(old&&old.productId!==x.productId)fail('INVALID','لا يمكن تغيير معرف الصنف لتشغيلة موجودة.');
  if(s.stock.some(b=>b.id!==old?.id&&(b.code===x.code||(x.gtin&&b.gtin===x.gtin&&b.lot===x.lot&&b.expiry===x.expiry&&b.location===x.location))))fail('DUPLICATE','يوجد ملصق أو تشغيلة مطابقة مسجلة مسبقاً.');
  if(x.gtin&&s.stock.some(b=>b.id!==old?.id&&b.gtin===x.gtin&&b.productId!==x.productId))fail('INVALID','رقم GTIN مرتبط بصنف مختلف.');
  const related=s.stock.filter(b=>b.id!==old?.id&&b.productId===x.productId);if(related.some(b=>b.gtin!==x.gtin||b.strength!==x.strength||b.form!==x.form))fail('INVALID','معرف الصنف مرتبط بتركيز أو شكل أو GTIN مختلف. استخدم معرف صنف مستقل.');
  if(related.some(b=>b.name!==x.name||b.nameAr!==x.nameAr||b.lasa!==x.lasa||b.highAlert!==x.highAlert))fail('INVALID','الاسم وتصنيف الخطورة يجب أن يتطابقا في جميع تشغيلات الصنف.');
  x.id=old?.id||id();if(old)s.stock[s.stock.indexOf(old)]=x;else s.stock.push(x);log(s,old?'BATCH_UPDATE':'BATCH_ADD',{actor:actor.id,batchId:x.id,lot:x.lot,before:old||null,after:x});return {batch:x};
 }
 if(action==='scan'){
  const v=evaluate(s.stock,p.raw,actor.location);if(v.serial&&s.serials[v.batch.gtin+'|'+v.serial])fail('DUPLICATE','سبق تسجيل صرف هذه العبوة المتسلسلة.');
  if(v.earlier){log(s,'FEFO_BLOCK',{actor:actor.id,batchId:v.batch.id,earlierId:v.earlier.id});return {...view(v),session:null,step:0}}
  for(let [k,x] of Object.entries(s.sessions))if((!x.completed&&x.until<Date.now())||(x.completed&&x.until<Date.now()-86400000))delete s.sessions[k];
  const token=id();s.sessions[token]={actor:actor.id,location:actor.location,raw:clean(p.raw),fingerprint:fingerprint(v.batch),batchId:v.batch.id,required:v.required,step:0,until:Date.now()+5*60000,completed:null};return {...view(v),session:token,step:0};
 }
 if(action==='cancel'){let x=safeSession(s,p,actor);if(!x.completed)delete s.sessions[p.session];return {ok:true}}
 if(action==='check'){
  let x=safeSession(s,p,actor);if(x.completed)return {completed:x.completed,step:x.step};const v=recheck(s,x);if(x.required!==2)fail('CHECK','لا توجد خطوات إضافية لهذا الدواء.');let n=Number(p.step);if(n===x.step&&n>0)return {step:x.step};if(n!==x.step+1||n>2)fail('CHECK','يجب إكمال خطوات التحقق بالترتيب.');x.step=n;log(s,'CHECK_'+n,{actor:actor.id,batchId:v.batch.id,session:p.session});return {step:n};
 }
 if(action==='take'){
  let x=safeSession(s,p,actor);if(x.completed)return x.completed;const v=recheck(s,x);if(x.step!==x.required)fail('CHECK','أكمل خطوات التحقق قبل تسجيل الصرف.');const b=v.batch;b.quantity-=1;const receipt={receipt:id(),batchId:b.id,name:b.nameAr,lot:b.lot,remaining:b.quantity,at:new Date().toISOString()};if(v.serial)s.serials[b.gtin+'|'+v.serial]=receipt.receipt;x.completed=receipt;log(s,'DISPENSE',{actor:actor.id,batchId:b.id,lot:b.lot,quantity:1,remaining:b.quantity,receipt:receipt.receipt,checks:x.step,serial:v.serial||null});return receipt;
 }
 fail('INVALID','طلب غير معروف.');
}
