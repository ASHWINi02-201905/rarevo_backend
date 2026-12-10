/* Offline test of discount codes: checkout rules, admin input validation, usage counting. No network, no Neon.
   Usage: node scripts/test-promos.js */
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
process.env.JWT_SECRET='offline-test-secret';
process.env.DATA_DIR=path.join(os.tmpdir(),'rarevo-offline-test');
process.env.DATABASE_URL='postgresql://offline-test@localhost/never-used';
register(new URL('./test-support/loader.mjs', import.meta.url));
const { resolvePromo, cleanPromo, statusOf, promoOut, redeemPromo } = await import('../lib/promos.js');
let pass=0, fail=0;
const check=(name,cond)=>{ (cond?pass++:fail++); console.log((cond?'PASS  ':'FAIL  ')+name); };
const throwsMsg=async(fn,re)=>{ try{ await fn(); return false;}catch(e){ return re.test(e.message);} };

const now=Date.now(), DAY=864e5;
const rows={
  LIVE:   {code:'LIVE',percent:15,active:true,minOrder:0,maxUses:null,usedCount:3,startsAt:null,expiresAt:null},
  PAUSED: {code:'PAUSED',percent:10,active:false,minOrder:0,maxUses:null,usedCount:0,startsAt:null,expiresAt:null},
  EXPIRED:{code:'EXPIRED',percent:10,active:true,minOrder:0,maxUses:null,usedCount:0,startsAt:null,expiresAt:now-DAY},
  FUTURE: {code:'FUTURE',percent:10,active:true,minOrder:0,maxUses:null,usedCount:0,startsAt:now+DAY,expiresAt:null},
  FULL:   {code:'FULL',percent:10,active:true,minOrder:0,maxUses:5,usedCount:5,startsAt:null,expiresAt:null},
  MIN:    {code:'MIN',percent:20,active:true,minOrder:3000,maxUses:null,usedCount:0,startsAt:null,expiresAt:null},
};
let updates=[];
const client=(tableExists=true)=>({ query: async (sql,args)=>{
  if(/to_regclass/.test(sql)) return {rows:[{t: tableExists?'promo_codes':null}]};
  if(/FROM promo_codes/.test(sql)) return {rows: rows[args[0]]?[rows[args[0]]]:[]};
  if(/UPDATE promo_codes/.test(sql)){ updates.push(args); return {rowCount:1}; }
  throw new Error('unexpected sql '+sql);
}});

// --- checkout resolution
check('valid code returns its percent',(await resolvePromo(client(),'live',1000)).percent===15);
check('code is case/space-insensitive',(await resolvePromo(client(),'  LiVe ',1000)).code==='LIVE');
check('unknown code rejected',await throwsMsg(()=>resolvePromo(client(),'NOPE',1000),/isn’t valid/));
check('paused code rejected',await throwsMsg(()=>resolvePromo(client(),'PAUSED',1000),/isn’t valid/));
check('expired code rejected',await throwsMsg(()=>resolvePromo(client(),'EXPIRED',1000),/expired/));
check('not-yet-started code rejected',await throwsMsg(()=>resolvePromo(client(),'FUTURE',1000),/isn’t active yet/));
check('fully used code rejected',await throwsMsg(()=>resolvePromo(client(),'FULL',1000),/fully redeemed/));
check('below minimum order rejected',await throwsMsg(()=>resolvePromo(client(),'MIN',2999),/at least ₹3000/));
check('at minimum order accepted',(await resolvePromo(client(),'MIN',3000)).percent===20);
check('no subtotal given skips the minimum check (cart preview)',(await resolvePromo(client(),'MIN',null)).percent===20);
check('empty code rejected',await throwsMsg(()=>resolvePromo(client(),'',1000),/isn’t valid/));
// --- table not created yet -> built-in RAREVO10 still works, others rejected
globalThis.__rvPromoTable=false;
check('fallback: RAREVO10 works before db:init',(await resolvePromo(client(false),'rarevo10',500)).percent===10);
globalThis.__rvPromoTable=false;
check('fallback: unknown code rejected before db:init',await throwsMsg(()=>resolvePromo(client(false),'LIVE',500),/isn’t valid/));
// --- validation of admin input
const ok=cleanPromo({code:' festive15 ',percent:'15',description:'Diwali',minOrder:'2000',maxUses:'100',startsOn:'2026-12-10',expiresOn:'2026-12-31'},null);
check('create: code upper-cased/trimmed',ok.code==='FESTIVE15');
check('create: numbers parsed',ok.percent===15&&ok.minOrder===2000&&ok.maxUses===100);
check('create: expiry is end of that India day',ok.expiresAt===Date.parse('2026-12-31T23:59:59.999+05:30'));
check('create: blank limits mean none',(()=>{const c=cleanPromo({code:'ABC',percent:5,minOrder:'',maxUses:'',startsOn:'',expiresOn:''},null);return c.minOrder===0&&c.maxUses===null&&c.startsAt===null&&c.expiresAt===null})());
const bad=async(b,re,label)=>check('reject: '+label,await throwsMsg(async()=>cleanPromo(b,null),re));
await bad({code:'A',percent:10},/3 to 20/,'code too short');
await bad({code:'HAS SPACE',percent:10},/3 to 20/,'code with a space');
await bad({code:'BAD<>',percent:10},/3 to 20/,'code with symbols');
await bad({code:'OKAY',percent:0},/from 1 to 90/,'0 percent');
await bad({code:'OKAY',percent:95},/from 1 to 90/,'95 percent');
await bad({code:'OKAY',percent:10.5},/whole number/,'fractional percent');
await bad({code:'OKAY',percent:10,maxUses:0},/Maximum uses/,'0 max uses');
await bad({code:'OKAY',percent:10,minOrder:-5},/Minimum order/,'negative minimum');
await bad({code:'OKAY',percent:10,startsOn:'10-12-2026'},/must be a date/,'wrong date format');
await bad({code:'OKAY',percent:10,startsOn:'2026-12-20',expiresOn:'2026-12-10'},/before the start/,'expiry before start');
// --- edit keeps untouched fields
const edit=cleanPromo({active:false},{...rows.LIVE,description:'x'});
check('edit: pausing keeps percent and code',edit.active===false&&edit.percent===15&&edit.code==='LIVE');
// --- status labels
check('status labels',[rows.LIVE,rows.PAUSED,rows.EXPIRED,rows.FUTURE,rows.FULL].map(r=>statusOf(r)).join()==='active,paused,expired,scheduled,used_up');
// --- redeem / give back
updates=[]; globalThis.__rvPromoTable=true;
await redeemPromo(client(),'live',1); await redeemPromo(client(),'live',-1); await redeemPromo(client(),'',1);
check('redeem +1, -1, and ignores empty code',updates.length===2&&updates[0][1]===1&&updates[1][1]===-1);
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail?1:0);
