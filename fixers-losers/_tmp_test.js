
const base='/systems/fixers-losers/module/';
const st=await import(base+'combat/state.js'), ta=await import(base+'token-actions.js');
const W8=ms=>new Promise(r=>setTimeout(r,ms));
const tok=n=>canvas.tokens.placeables.find(t=>t.name===n);
const P='Ошмёток', N='Клубный Решала';
const note=(t)=>{let d=document.getElementById('tst'); if(!d){d=document.createElement('div');d.id='tst';d.style.cssText='position:fixed;right:330px;bottom:120px;z-index:9999;background:#fff;color:#000;font:13px monospace;padding:6px;max-width:620px;pointer-events:none;white-space:pre-wrap';document.body.appendChild(d)} d.textContent=t};
const saved={};
const q=s=>document.querySelector('.fl-clash-win '+s);
const state=()=>[P,N].map(n=>n+': attack='+(tok(n).document.getFlag('fixers-losers','chosenAttack')?.itemId??'-')+' slots='+ta.readSlots(tok(n).document).map(s=>(s.pick?'pick ':'')+(s.target?'стрелка':'пусто')).join(', ')).join('\n');
const stages=[
 async()=>{ const c=st.getCombat(); if(c && (c.phase!=='setup'||c.participants.length)) return note('ЕСТЬ БОЙ '+JSON.stringify(c).slice(0,200));
   for(const n of [P,N]){const d=tok(n).document; saved[n]={c:d.getFlag('fixers-losers','chosenAttack')??null, s:d.getFlag('fixers-losers','slots')??null};
     const a=tok(n).actor.items.filter(i=>i.type==='attack'); await d.setFlag('fixers-losers','chosenAttack',{itemId:a[0].id,hidden:false});}
   await st.send('create'); await st.send('add',{tokenIds:[tok(P).id,tok(N).id]}); await st.send('start'); await W8(1500);
   const ns=ta.readSlots(tok(N).document); const na=tok(N).actor.items.filter(i=>i.type==='attack'); if(ns[1]) await ta.setSlotAttack(tok(N),ns[1].id,na[1].id);
   canvas.tokens.releaseAll(); document.querySelector('.fl-combat [data-do=close]')?.click(); note('скорости без выделения токенов') },
 async()=>{ const c=st.getCombat(); const p=ta.readSlots(tok(P).document), n=ta.readSlots(tok(N).document);
   const lock=async(t,i,target,attack)=>{const s=ta.readSlots(t.document); s[i]={...s[i],target:target.id,attackId:attack}; await ta.writeSlots(t.document,s)};
   const pa=tok(P).document.getFlag('fixers-losers','chosenAttack').itemId, na=tok(N).document.getFlag('fixers-losers','chosenAttack').itemId;
   await lock(tok(P),0,tok(N),pa); for(let i=0;i<n.length;i++) await lock(tok(N),i,tok(P),ta.slotAttack(tok(N).document,n[i]).id);
   await st.send('toResolve'); await W8(900); document.querySelector('.fl-cb-sword:not([disabled])')?.click()??await st.send('resolve'); await W8(1200); note('ДО:\n'+state()) },
 async()=>{ q('[data-palette=blue]').click(); await W8(900); q('.s0 .fl-cl-line [data-id]').click(); await W8(230); note('разбивание') },
 async()=>{ const b=[...document.querySelectorAll('.fl-clash-win .s1 .fl-cl-line [data-id]')][0]; b.dispatchEvent(new MouseEvent('auxclick',{button:1,bubbles:true})); await W8(150); note('удаление') },
 async()=>{ q('[data-do=finish]').click(); await W8(800); document.querySelectorAll('.fl-clash-win [data-light]').forEach(i=>{i.value='0';i.dispatchEvent(new Event('input',{bubbles:true}))}); q('[data-do=apply]').click(); await W8(2000); note('ПОСЛЕ:\n'+state()) },
 async()=>{ await st.send('end'); await W8(1500); for(const n of [P,N]){const d=tok(n).document, v=saved[n]; if(v.c) await d.setFlag('fixers-losers','chosenAttack',v.c); else await d.unsetFlag('fixers-losers','chosenAttack'); if(v.s) await d.setFlag('fixers-losers','slots',v.s); else await d.unsetFlag('fixers-losers','slots');} note('очищено: бой='+canvas.scene.getFlag('fixers-losers','combat')) },
];
let i=0, busy=false;
window.addEventListener('keydown',async e=>{ if(e.key!=='F8'||busy) return; busy=true; try{ await stages[i++]?.() }catch(x){ note('ERR '+x.stack) } busy=false },true);
note('готово');
